"use strict";

import { execFile } from "child_process";
import * as fs from "fs-extra";
import { tmpdir } from "os";
import { join } from "path";
import { URL } from "url";
import localize from "../localize";
import { CustomConfig } from "../models/customConfig.model";
import { File, FileService } from "./file.service";

// Only these two folders are read and written. Anything else in the repository
// is left alone.
const USER_FOLDER = "vscode/User/";
const CUSTOM_FILES_FOLDER = "vscode/CustomFiles/";

const LOCAL_REF = "refs/heads/settings-sync";

export interface IRepositoryFiles {
  [gistName: string]: { content: string };
}

interface ISnapshot {
  /** Last commit of the branch, null if the branch does not exist. */
  tip: string;
  /** Commit a new one is based on, null if the repository is empty. */
  parent: string;
  files: IRepositoryFiles;
}

type Git = (args: string[], input?: Buffer) => Promise<Buffer>;

/**
 * Stores the settings in a branch of a Git repository. Files are named like in
 * the gist, so that upload and download can treat both the same.
 *
 * Every operation uses its own temporary bare repository. File names and
 * content therefore do not depend on the file system or the Git configuration,
 * and there is no Git folder in the User folder that could be uploaded.
 */
export class RepositoryService {
  private readonly url: string;
  private readonly branch: string;
  private readonly token: string;

  constructor(config: CustomConfig) {
    this.url = config.repositoryUrl.trim();
    this.branch = config.repositoryBranch.trim();
    this.token = config.repositoryToken.trim();

    if (/^https?:\/\/[^/@]*:[^/]*@/i.test(this.url)) {
      throw new Error(localize("common.error.repositoryUrlPassword"));
    }
  }

  /**
   * Commits the files on top of the branch and pushes it.
   * @param knownCommit the commit that was last uploaded or downloaded
   * @param confirm called before replacing settings of another commit
   * @returns the last commit of the branch, or null if it was not confirmed
   */
  public async Upload(
    files: File[],
    knownCommit: string,
    confirm: () => Promise<boolean>
  ): Promise<{ commit: string; changed: boolean }> {
    return this.withGit(async git => {
      const { tip, parent, files: remoteFiles } = await this.read(git);

      const newFiles: IRepositoryFiles = {};
      for (const name of Object.keys(remoteFiles)) {
        // The keybindings of other operating systems are not in the list.
        if (name.startsWith("keybindings")) {
          newFiles[name] = remoteFiles[name];
        }
      }
      for (const file of files) {
        if (file.content !== "") {
          newFiles[file.gistName.replace(/\\/g, "|")] = {
            content: file.content
          };
        }
      }

      if (tip && this.isEqual(newFiles, remoteFiles)) {
        return { commit: tip, changed: false };
      }
      const hasUnknownSettings =
        tip && tip !== knownCommit && Object.keys(remoteFiles).length > 0;
      if (hasUnknownSettings && !(await confirm())) {
        return null;
      }

      await this.commit(git, newFiles, parent);
      // Not forced: if someone else pushed in the meantime, this has to fail.
      await git([
        "push",
        "--quiet",
        this.url,
        `${LOCAL_REF}:refs/heads/${this.branch}`
      ]);
      const commit = (await git(["rev-parse", LOCAL_REF])).toString().trim();
      return { commit, changed: true };
    });
  }

  /**
   * @param knownCommit nothing is downloaded if this is the last commit
   * @returns null if there is nothing new
   */
  public async Download(
    knownCommit: string
  ): Promise<{ commit: string; files: IRepositoryFiles }> {
    return this.withGit(async git => {
      const tip = (await this.getRefs(git))[`refs/heads/${this.branch}`];
      if (!tip) {
        throw new Error(localize("common.error.branchNotFound", this.branch));
      }
      if (tip === knownCommit) {
        return null;
      }
      const snapshot = await this.read(git);
      return { commit: snapshot.tip, files: snapshot.files };
    });
  }

  private async withGit<T>(action: (git: Git) => Promise<T>): Promise<T> {
    const directory = await fs.mkdtemp(join(tmpdir(), "settings-sync-"));
    try {
      const env = this.getEnvironment(directory);
      const git: Git = (args, input) => this.run(args, env, input);
      await git(["check-ref-format", "--branch", this.branch]);
      await git(["init", "--quiet", "--bare", "--template="]);
      return await action(git);
    } finally {
      await fs.remove(directory);
    }
  }

  private getEnvironment(directory: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_DIR: directory,
      GIT_WORK_TREE: undefined,
      GIT_TERMINAL_PROMPT: "0"
    };
    if (this.token && /^https?:/i.test(this.url)) {
      // Other users can see the arguments of a process, but not its
      // environment. The header is only sent to the host of the repository.
      const credentials = Buffer.from(`x-access-token:${this.token}`);
      Object.assign(env, {
        GIT_ASKPASS: "",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: `http.${new URL(this.url).origin}/.extraHeader`,
        GIT_CONFIG_VALUE_0: `Authorization: Basic ${credentials.toString(
          "base64"
        )}`,
        GIT_CONFIG_KEY_1: "credential.helper",
        GIT_CONFIG_VALUE_1: ""
      });
    }
    return env;
  }

  private run(
    args: string[],
    env: NodeJS.ProcessEnv,
    input?: Buffer
  ): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        args,
        {
          encoding: "buffer",
          env,
          maxBuffer: 256 * 1024 * 1024,
          timeout: 2 * 60 * 1000,
          windowsHide: true
        },
        (err: any, stdout: Buffer, stderr: Buffer) => {
          if (!err) {
            resolve(stdout);
          } else if (err.code === "ENOENT") {
            reject(new Error(localize("common.error.gitNotFound")));
          } else {
            const reason = stderr.toString().trim() || err.message;
            const loginFailed = /could not read (Username|Password)|Authentication failed/;
            const key = loginFailed.test(reason)
              ? "common.error.gitLogin"
              : "common.error.git";
            reject(new Error(localize(key, reason)));
          }
        }
      );
      // If Git exits early, the callback above reports why.
      child.stdin.on("error", () => undefined);
      child.stdin.end(input);
    });
  }

  private async getRefs(git: Git): Promise<{ [name: string]: string }> {
    const refs = {};
    const output = await git([
      "ls-remote",
      this.url,
      "HEAD",
      `refs/heads/${this.branch}`
    ]);
    for (const line of output.toString().split("\n")) {
      const [hash, name] = line.split("\t");
      refs[name] = hash;
    }
    return refs;
  }

  private async read(git: Git): Promise<ISnapshot> {
    const refs = await this.getRefs(git);
    const branch = `refs/heads/${this.branch}`;
    // A new branch starts from the default branch.
    const ref = refs[branch] ? branch : refs.HEAD ? "HEAD" : null;
    if (!ref) {
      return { tip: null, parent: null, files: {} };
    }

    await git(["fetch", "--quiet", "--no-tags", "--depth=1", this.url, ref]);
    const parent = (await git(["rev-parse", "FETCH_HEAD"])).toString().trim();
    return {
      tip: ref === branch ? parent : null,
      parent,
      files: await this.readFiles(git, parent)
    };
  }

  private async readFiles(git: Git, commit: string): Promise<IRepositoryFiles> {
    const tree = await git([
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      commit,
      USER_FOLDER,
      CUSTOM_FILES_FOLDER
    ]);
    const entries = tree
      .toString()
      .split("\0")
      .map(entry => entry.match(/^100\d+ blob (\w+)\t([^]+)$/))
      .filter(match => match !== null);

    const hashes = entries.map(([, hash]) => hash + "\n").join("");
    const blobs = await git(["cat-file", "--batch"], Buffer.from(hashes));

    const files: IRepositoryFiles = {};
    let offset = 0;
    for (const [, , path] of entries) {
      // <hash> blob <size>\n<content>\n
      const start = blobs.indexOf("\n", offset) + 1;
      const header = blobs.toString("utf8", offset, start);
      const end = start + Number(header.split(" ")[2]);
      files[this.toGistName(path)] = {
        content: blobs.toString("utf8", start, end)
      };
      offset = end + 1;
    }
    return files;
  }

  private async commit(git: Git, files: IRepositoryFiles, parent: string) {
    const input: Buffer[] = [];
    const addLine = (line: string) => input.push(Buffer.from(line + "\n"));
    const addData = (text: string) => {
      const data = Buffer.from(text);
      addLine(`data ${data.length}`);
      input.push(data);
      addLine("");
    };
    const quote = (path: string) =>
      `"${path.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\n")}"`;

    addLine(`commit ${LOCAL_REF}`);
    addLine(`committer ${await this.getCommitter(git)}`);
    addData("Update Visual Studio Code settings");
    if (parent) {
      addLine(`from ${parent}`);
    }
    for (const folder of [USER_FOLDER, CUSTOM_FILES_FOLDER]) {
      addLine(`D ${quote(folder.slice(0, -1))}`);
    }
    for (const name of Object.keys(files).sort()) {
      addLine(`M 100644 inline ${quote(this.toPath(name))}`);
      addData(files[name].content);
    }

    await git(["fast-import", "--quiet"], Buffer.concat(input));
  }

  private async getCommitter(git: Git): Promise<string> {
    try {
      return (await git(["var", "GIT_COMMITTER_IDENT"])).toString().trim();
    } catch (err) {
      // No name or email address is configured.
      const seconds = Math.floor(Date.now() / 1000);
      return `Settings Sync <settings-sync@localhost> ${seconds} +0000`;
    }
  }

  private isEqual(a: IRepositoryFiles, b: IRepositoryFiles): boolean {
    const names = Object.keys(a);
    return (
      names.length === Object.keys(b).length &&
      names.every(name => b[name] && a[name].content === b[name].content)
    );
  }

  private toPath(gistName: string): string {
    const prefix = FileService.CUSTOMIZED_SYNC_PREFIX;
    return gistName.startsWith(prefix)
      ? CUSTOM_FILES_FOLDER + gistName.slice(prefix.length)
      : USER_FOLDER + gistName.replace(/\|/g, "/");
  }

  private toGistName(path: string): string {
    if (path.split(/[\\/|]/).includes("..")) {
      throw new Error(localize("common.error.repositoryPath", path));
    }
    return path.startsWith(CUSTOM_FILES_FOLDER)
      ? FileService.CUSTOMIZED_SYNC_PREFIX +
          path.slice(CUSTOM_FILES_FOLDER.length)
      : path.slice(USER_FOLDER.length).replace(/\//g, "|");
  }
}
