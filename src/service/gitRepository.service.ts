"use strict";

import { execFile } from "child_process";
import * as fs from "fs-extra";
import * as path from "path";
import { File, FileService } from "./file.service";

export interface IGitExecutor {
  run(args: string[], cwd?: string): Promise<string>;
}

export class GitCommandError extends Error {
  constructor(
    public args: string[],
    public code: number | string | undefined,
    public stderr: string,
    message?: string
  ) {
    super(message || stderr.trim() || `git ${args.join(" ")} failed`);
    // Restores the prototype chain broken by the ES5 downlevel of
    // `extends Error`, so that `instanceof` keeps working.
    Object.setPrototypeOf(this, GitCommandError.prototype);
  }
}

/**
 * Runs the `git` binary available on the machine through child_process.
 */
export class ShellGitExecutor implements IGitExecutor {
  public run(args: string[], cwd?: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      execFile(
        "git",
        args,
        {
          cwd,
          maxBuffer: 10 * 1024 * 1024,
          env: {
            ...process.env,
            // never block on a credential prompt inside the extension host.
            GIT_TERMINAL_PROMPT: "0"
          }
        },
        (error, stdout, stderr) => {
          if (error) {
            if ((error.code as any) === "ENOENT") {
              reject(new GitCommandError(args, "ENOENT", stderr));
            } else {
              reject(new GitCommandError(args, error.code, stderr));
            }
            return;
          }
          resolve(stdout);
        }
      );
    });
  }
}

export enum GitErrorType {
  /** `git` binary could not be found on the machine. */
  MissingGit = "missingGit",
  /** Remote rejected the credentials (bad/expired token, missing scope). */
  Authentication = "authentication",
  /** Remote repository (or branch) does not exist. */
  RepositoryNotFound = "repositoryNotFound",
  /** Remote branch moved ahead of the local branch. */
  NonFastForward = "nonFastForward",
  /** Anything else. */
  Unknown = "unknown"
}

/**
 * Pure helpers - no git binary and no extension host required, so they can
 * be unit tested directly.
 */
export class GitUrlUtil {
  /**
   * Expands the `owner/repo` shorthand to a full HTTPS url. Anything that
   * already looks like a url (https, ssh, git, local path) is kept as-is.
   */
  public static Normalize(url: string): string {
    if (GitUrlUtil.SHORTHAND.test(url)) {
      return `https://github.com/${url}.git`;
    }
    return url;
  }

  /**
   * Returns the url to use as the git remote. When a token is provided it is
   * embedded in an HTTPS url so that clone/push/pull work without a
   * credential helper:
   *  - github.com  => https://x-access-token:<token>@github.com/owner/repo.git
   *  - anything else (GitLab, GHE...) => https://oauth2:<token>@host/owner/repo.git
   * SSH urls are converted to HTTPS. Without a token the (normalized) url is
   * returned untouched, which keeps public repositories and existing
   * credential helpers working.
   */
  public static WithToken(url: string, token: string): string {
    const normalized = GitUrlUtil.Normalize(url);

    if (!token) {
      return normalized;
    }

    const sshMatch = normalized.match(GitUrlUtil.SSH_URL);
    let hostname: string;
    let pathname: string;

    if (sshMatch) {
      hostname = sshMatch[1];
      pathname = sshMatch[2];
    } else {
      try {
        const parsed = new URL(normalized);
        hostname = parsed.hostname;
        pathname = parsed.pathname.replace(/^\//, "");
      } catch (err) {
        // local path or another form we can not embed a token in.
        return normalized;
      }
    }

    const isGitHub = /(^|\.|\-)github(\.|$|-)/i.test(hostname);
    const user = isGitHub ? "x-access-token" : "oauth2";
    const encodedPath = pathname.replace(/^\/+/, "");

    return `https://${user}:${encodeURIComponent(
      token
    )}@${hostname}/${encodedPath}`;
  }

  private static SSH_URL = /^(?:git@|ssh:\/\/git@)([^:/]+)[:/](.+)$/;
  private static SHORTHAND = /^[\w.-]+\/[\w.-]+$/;
}

/**
 * Maps the sync file names (gistName, where `|` separates nested paths,
 * e.g. `snippets/vue.json|tailwind.json`) to paths inside the repository.
 */
export class GitRepositoryPathUtil {
  /** Directory that holds customized-sync files inside the repository. */
  public static CUSTOMIZED_SYNC_FOLDER = "customized_sync";

  public static GistNameToSegments(gistName: string): string[] {
    const prefix = FileService.CUSTOMIZED_SYNC_PREFIX;
    if (gistName.indexOf(prefix) === 0) {
      return [
        GitRepositoryPathUtil.CUSTOMIZED_SYNC_FOLDER,
        gistName.slice(prefix.length)
      ];
    }
    return gistName.split("|");
  }

  public static SegmentsToGistName(segments: string[]): string {
    if (segments[0] === GitRepositoryPathUtil.CUSTOMIZED_SYNC_FOLDER) {
      return FileService.CUSTOMIZED_SYNC_PREFIX + segments.slice(1).join("|");
    }
    return segments.join("|");
  }

  /** Repository-relative path (using `/`) for a sync file. */
  public static GistNameToRelativePath(
    subDirectory: string,
    gistName: string
  ): string {
    const segments = GitRepositoryPathUtil.GistNameToSegments(gistName);
    return [subDirectory, ...segments]
      .filter(segment => segment !== "" && segment !== ".")
      .join("/");
  }

  /**
   * True when a repository path holds a sync artifact: a customized-sync
   * file, a snippet or one of the known top-level settings files. Paths
   * matching nothing belong to the repository itself (README.md,
   * .gitignore, ...) and must be ignored by the sync flows, so they are
   * neither applied locally nor deleted during an upload.
   */
  public static IsSyncPath(
    segments: string[],
    snippetFolder: string,
    knownFileNames: string[]
  ): boolean {
    if (!segments || segments.length === 0) {
      return false;
    }
    const first = segments[0];
    return (
      first === GitRepositoryPathUtil.CUSTOMIZED_SYNC_FOLDER ||
      first === snippetFolder ||
      knownFileNames.indexOf(first) > -1
    );
  }
}

/**
 * Classifies git failures into actionable error types (and the localized
 * message key shown to the user).
 */
export class GitErrorUtil {
  public static Type(error: any): GitErrorType {
    if (error instanceof GitCommandError && error.code === "ENOENT") {
      return GitErrorType.MissingGit;
    }

    const stderr: string =
      error && error.stderr ? String(error.stderr) : String(error || "");

    if (
      /authentication failed|invalid username or (password|token)|bad credentials|HTTP 40[13]|could not read (username|password)|permission denied \(publickey/i.test(
        stderr
      )
    ) {
      return GitErrorType.Authentication;
    }

    if (/repository not found|HTTP 404/i.test(stderr)) {
      return GitErrorType.RepositoryNotFound;
    }

    if (/non-fast-forward|updates were rejected|fetch first/i.test(stderr)) {
      return GitErrorType.NonFastForward;
    }

    return GitErrorType.Unknown;
  }

  /** Localization key describing the failure. */
  public static MessageKey(error: any): string {
    switch (GitErrorUtil.Type(error)) {
      case GitErrorType.MissingGit:
        return "common.error.gitMissing";
      case GitErrorType.Authentication:
        return "common.error.gitAuthentication";
      case GitErrorType.RepositoryNotFound:
        return "common.error.gitNotFound";
      case GitErrorType.NonFastForward:
        return "common.error.gitNonFastForward";
      default:
        return "common.error.message";
    }
  }
}

export interface IRepositoryOptions {
  url: string;
  branch: string;
  token: string;
}

/**
 * Git repository sync backend (alternative to the GitHub Gist backend).
 *
 * All methods take the repository folder explicitly so the service can be
 * unit tested without the extension host.
 */
export class GitRepositoryService {
  public COMMIT_USER_NAME = "Settings Sync";
  public COMMIT_USER_EMAIL = "code-settings-sync@users.noreply.github.com";

  constructor(private executor: IGitExecutor = new ShellGitExecutor()) {}

  public async IsRepository(folder: string): Promise<boolean> {
    try {
      await this.run(["rev-parse", "--is-inside-work-tree"], folder);
      return true;
    } catch (err) {
      return false;
    }
  }

  /**
   * Clones the repository into `folder` (or repairs an existing clone) and
   * checks out the configured branch. Handles:
   *  - empty repositories (clone fails or clones without a branch),
   *  - branches that only exist locally (first push to a new branch),
   *  - url changes in the settings (remote is re-pointed).
   */
  public async EnsureRepository(
    folder: string,
    options: IRepositoryOptions
  ): Promise<void> {
    const branch =
      options.branch && options.branch !== "" ? options.branch : "master";
    const remoteUrl = GitUrlUtil.WithToken(options.url, options.token);

    await fs.mkdirs(folder);
    const exists = await this.IsRepository(folder);

    if (!exists) {
      try {
        await this.run(["clone", "--branch", branch, remoteUrl, folder]);
      } catch (err) {
        if (err instanceof GitCommandError && (err.code as any) === "ENOENT") {
          throw err;
        }
        // Empty repository, unknown branch or an auth problem that the init
        // fallback cannot fix either. Reset the folder and start from an
        // empty repository - the first upload pushes the initial commit.
        await fs.remove(folder);
        await fs.mkdirs(folder);
        await this.run(["init"], folder);
        await this.run(["remote", "add", "origin", remoteUrl], folder);
      }
    } else {
      try {
        const currentUrl = (
          await this.run(["remote", "get-url", "origin"], folder)
        ).trim();
        if (currentUrl !== remoteUrl) {
          await this.run(["remote", "set-url", "origin", remoteUrl], folder);
        }
      } catch (err) {
        // no origin remote yet
        await this.run(["remote", "add", "origin", remoteUrl], folder);
      }
    }

    // Commits are authored by the extension, not by the user's global
    // git identity (which may not exist on a fresh machine). Signing is
    // disabled for the same reason.
    await this.run(["config", "user.name", this.COMMIT_USER_NAME], folder);
    await this.run(["config", "user.email", this.COMMIT_USER_EMAIL], folder);
    await this.run(["config", "commit.gpgsign", "false"], folder);

    await this.CheckoutBranch(folder, branch);
  }

  /**
   * Checks out `branch`, tracking origin/branch when it exists on the
   * remote, otherwise creating it locally so it can be pushed.
   */
  public async CheckoutBranch(folder: string, branch: string): Promise<void> {
    let remoteHasBranch = true;
    try {
      await this.run(["fetch", "origin", branch], folder);
    } catch (err) {
      remoteHasBranch = false;
    }

    const localHasBranch = await this.BranchExists(folder, branch);

    if (remoteHasBranch && (await this.RemoteBranchExists(folder, branch))) {
      if (localHasBranch) {
        await this.run(["checkout", branch], folder);
      } else {
        await this.run(
          ["checkout", "-b", branch, "--track", `origin/${branch}`],
          folder
        );
      }
    } else if (localHasBranch) {
      await this.run(["checkout", branch], folder);
    } else {
      // new branch that exists nowhere yet (first upload of a new branch)
      await this.run(["checkout", "-B", branch], folder);
    }
  }

  /**
   * Download side: hard syncs the working tree to origin/branch
   * (`git pull` semantics, forced as described in issue #413).
   */
  public async ForcePull(folder: string, branch: string): Promise<void> {
    try {
      await this.run(["fetch", "origin", branch], folder);
    } catch (err) {
      // branch not on the remote - nothing to pull yet.
      return;
    }

    if (!(await this.RemoteBranchExists(folder, branch))) {
      return;
    }

    if (await this.BranchExists(folder, branch)) {
      await this.run(["checkout", branch], folder);
    }
    await this.run(["reset", "--hard", `origin/${branch}`], folder);
  }

  /**
   * Upload side: stages every change under the repository and commits it.
   * Returns false when the working tree is clean (nothing to upload).
   */
  public async StageAndCommit(
    folder: string,
    message: string
  ): Promise<boolean> {
    const status = await this.run(["status", "--porcelain"], folder);
    if (status.trim() === "") {
      return false;
    }

    await this.run(["add", "-A"], folder);
    await this.run(["commit", "-m", message], folder);
    return true;
  }

  public async Push(folder: string, branch: string): Promise<void> {
    await this.run(["push", "-u", "origin", branch], folder);
  }

  /** Files tracked by git in the repository (repository-relative, `/`). */
  public async ListTrackedFiles(folder: string): Promise<string[]> {
    const output = await this.run(["ls-files"], folder);
    return output.split("\n").filter(line => line !== "");
  }

  /** Files inside a sub-directory of the repository working tree. */
  public async ListWorkingTreeFiles(
    folder: string,
    subDirectory: string
  ): Promise<string[]> {
    const root = path.join(folder, subDirectory);
    if (!(await FileService.FileExists(root))) {
      return [];
    }
    const files: string[] = [];
    const stack: string[] = [""];
    while (stack.length > 0) {
      const current = stack.pop();
      const entries = await fs.readdir(path.join(root, current));
      for (const entry of entries) {
        const relative = current === "" ? entry : path.join(current, entry);
        const absolute = path.join(root, relative);
        const stat = await fs.lstat(absolute);
        if (stat.isDirectory()) {
          stack.push(relative);
        } else if (stat.isFile()) {
          files.push(relative.split(path.sep).join("/"));
        }
      }
    }
    return files;
  }

  /** Reads a sync file from the repository working tree. */
  public async ReadRepositoryFile(
    folder: string,
    subDirectory: string,
    gistName: string
  ): Promise<File> {
    const relativePath = GitRepositoryPathUtil.GistNameToRelativePath(
      subDirectory,
      gistName
    );
    const absolutePath = path.join(folder, ...relativePath.split("/"));
    if (!(await FileService.FileExists(absolutePath))) {
      return null;
    }
    const content = await FileService.ReadFile(absolutePath);
    return new File(path.basename(absolutePath), content, null, gistName);
  }

  /** Writes a sync file into the repository working tree. */
  public async WriteRepositoryFile(
    folder: string,
    subDirectory: string,
    file: File
  ): Promise<void> {
    const relativePath = GitRepositoryPathUtil.GistNameToRelativePath(
      subDirectory,
      file.gistName
    );
    const absolutePath = path.join(folder, ...relativePath.split("/"));
    await fs.mkdirs(path.dirname(absolutePath));
    await fs.writeFile(absolutePath, file.content);
  }

  /** Deletes a sync file from the repository working tree. */
  public async RemoveRepositoryFile(
    folder: string,
    subDirectory: string,
    gistName: string
  ): Promise<void> {
    const relativePath = GitRepositoryPathUtil.GistNameToRelativePath(
      subDirectory,
      gistName
    );
    await fs.remove(path.join(folder, ...relativePath.split("/")));
  }

  private async run(args: string[], cwd?: string): Promise<string> {
    return this.executor.run(args, cwd);
  }

  private async BranchExists(folder: string, branch: string): Promise<boolean> {
    try {
      await this.run(
        ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
        folder
      );
      return true;
    } catch (err) {
      return false;
    }
  }

  private async RemoteBranchExists(
    folder: string,
    branch: string
  ): Promise<boolean> {
    try {
      await this.run(
        ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`],
        folder
      );
      return true;
    } catch (err) {
      return false;
    }
  }
}
