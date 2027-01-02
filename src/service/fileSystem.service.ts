"use strict";

import { createHash } from "crypto";
import * as fs from "fs-extra";
import { dirname, extname, isAbsolute, join, relative, sep } from "path";
import * as recursiveRead from "recursive-readdir";
import localize from "../localize";
import { CustomConfig } from "../models/customConfig.model";
import { state } from "../state";
import { File, FileService } from "./file.service";

// Only these two folders are read and written. Anything else in the selected
// folder is left alone.
const ROOT = "vscode";
const USER_FOLDER = join(ROOT, "User");
const CUSTOM_FILES_FOLDER = join(ROOT, "CustomFiles");

const SYSTEM_FILES = [".DS_Store", "desktop.ini", "Thumbs.db"];

export interface IFolderFiles {
  [gistName: string]: { content: string };
}

/**
 * Stores the settings as plain files in a folder, for example in OneDrive,
 * Dropbox or a network share. Files are named like in the gist, so that upload
 * and download can treat both the same.
 *
 * Changes are detected with a hash of all files. Unlike the date of the last
 * upload, it also notices files that were edited by hand or that arrive later
 * than others because the folder is still being synchronized.
 */
export class FileSystemService {
  /**
   * Throws an error if settings can not be stored in the folder.
   */
  public static async CheckFolder(folder: string): Promise<void> {
    if (!isAbsolute(folder)) {
      throw new Error(localize("common.error.folderNotAbsolute", folder));
    }
    try {
      await fs.access(folder);
    } catch (err) {
      if (err.code === "ENOENT") {
        // It is not created, because the drive could just be disconnected.
        throw new Error(localize("common.error.folderNotFound", folder));
      }
      if (err.code === "ERR_UNC_HOST_NOT_ALLOWED") {
        throw new Error(localize("common.error.folderHost", folder));
      }
      throw err;
    }

    const root = join(await fs.realpath(folder), ROOT);
    const userFolder = await fs.realpath(state.environment.USER_FOLDER);
    const contains = (parent: string, child: string) => {
      const path = relative(parent, child);
      return path.split(sep)[0] !== ".." && !isAbsolute(path);
    };
    if (contains(root, userFolder) || contains(userFolder, root)) {
      throw new Error(localize("common.error.folderIsUserFolder", folder));
    }
  }

  private readonly folder = this.config.folderPath.trim();

  constructor(private readonly config: CustomConfig) {}

  /**
   * Replaces the settings in the folder.
   * @param knownHash the hash of the last upload or download
   * @param confirm called before replacing settings with another hash
   * @returns null if it was not confirmed
   */
  public async Upload(
    files: File[],
    knownHash: string,
    confirm: () => Promise<boolean>
  ): Promise<{ hash: string; changed: boolean }> {
    const oldFiles = await this.read();
    const newFiles: IFolderFiles = {};
    for (const name of Object.keys(oldFiles)) {
      // The keybindings of other operating systems are not in the list.
      if (name.startsWith("keybindings")) {
        newFiles[name] = oldFiles[name];
      }
    }
    for (const file of files) {
      if (file.content !== "") {
        newFiles[file.gistName.replace(/\\/g, "|")] = { content: file.content };
      }
    }

    const hash = this.getHash(newFiles);
    const oldHash = this.getHash(oldFiles);
    if (hash === oldHash) {
      return { hash, changed: false };
    }
    const oldNames = Object.keys(oldFiles);
    if (oldNames.length > 0 && oldHash !== knownHash && !(await confirm())) {
      return null;
    }

    // Delete first: names that only differ in case can be the same file.
    for (const name of oldNames.filter(key => !newFiles[key])) {
      await fs.remove(this.getPath(name));
    }
    for (const name of Object.keys(newFiles)) {
      const { content } = newFiles[name];
      if (!oldFiles[name] || oldFiles[name].content !== content) {
        await this.write(this.getPath(name), content);
      }
    }
    return { hash, changed: true };
  }

  /**
   * @param knownHash nothing is returned if the files still have this hash
   * @returns null if there is nothing new
   */
  public async Download(
    knownHash: string
  ): Promise<{ hash: string; files: IFolderFiles }> {
    const files = await this.read();
    if (Object.keys(files).length === 0) {
      throw new Error(localize("common.error.folderEmpty", this.folder));
    }
    const hash = this.getHash(files);
    return hash === knownHash ? null : { hash, files };
  }

  private async read(): Promise<IFolderFiles> {
    await FileSystemService.CheckFolder(this.folder);

    const files: IFolderFiles = {};
    const add = async (folder: string, getName: (path: string) => string) => {
      const directory = join(this.folder, folder);
      if (!(await fs.pathExists(directory))) {
        return;
      }
      for (const path of await recursiveRead(directory, SYSTEM_FILES)) {
        const name = getName(relative(directory, path));
        if (name) {
          files[name] = { content: await FileService.ReadFile(path) };
        }
      }
    };

    await add(USER_FOLDER, path => {
      const parts = path.split(sep);
      const isSupported =
        path === state.environment.FILE_EXTENSION_NAME ||
        this.config.supportedFileExtensions.includes(extname(path).slice(1));
      // Except on Windows, names can contain the characters that are used as
      // separators, which could lead out of the User folder on download.
      const isSafe = !parts.some(part => /[|\\]/.test(part));
      return isSupported && isSafe && parts.join("|");
    });
    await add(
      CUSTOM_FILES_FOLDER,
      path => FileService.CUSTOMIZED_SYNC_PREFIX + path.split(sep).join("/")
    );
    return files;
  }

  private async write(path: string, content: string) {
    await fs.mkdirp(dirname(path));
    // Renamed afterwards, so that there are no incomplete files if it fails.
    const temporaryPath = join(this.folder, ROOT, `${process.pid}.tmp`);
    try {
      await fs.writeFile(temporaryPath, content);
      await fs.rename(temporaryPath, path);
    } catch (err) {
      await fs.remove(temporaryPath);
      throw err;
    }
  }

  private getPath(gistName: string): string {
    const prefix = FileService.CUSTOMIZED_SYNC_PREFIX;
    return gistName.startsWith(prefix)
      ? join(this.folder, CUSTOM_FILES_FOLDER, gistName.slice(prefix.length))
      : join(this.folder, USER_FOLDER, ...gistName.split("|"));
  }

  private getHash(files: IFolderFiles): string {
    const hash = createHash("sha256");
    for (const name of Object.keys(files).sort()) {
      hash.update(JSON.stringify([name, files[name].content]));
    }
    return hash.digest("hex");
  }
}
