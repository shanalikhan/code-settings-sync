"use strict";

import * as fs from "fs-extra";
import * as path from "path";
import * as recursiveRead from "recursive-readdir";
import * as vscode from "vscode";
import { CustomConfig } from "../models/customConfig.model";

export class File {
  constructor(
    public fileName: string,
    public content: string,
    public filePath: string,
    public gistName: string
  ) {}
}
export class FileService {
  public static CUSTOMIZED_SYNC_PREFIX = "|customized_sync|";

  public static async ReadFile(filePath: string): Promise<string> {
    try {
      const data = await fs.readFile(filePath, { encoding: "utf8" });
      return data;
    } catch (err) {
      console.error(err);
      throw err;
    }
  }

  public static async IsDirectory(filepath: string): Promise<boolean> {
    try {
      const stat = await fs.lstat(filepath);
      return stat.isDirectory();
    } catch (err) {
      return false;
    }
  }

  public static async GetFile(
    filePath: string,
    fileName: string
  ): Promise<File> {
    const fileExists: boolean = await FileService.FileExists(filePath);

    if (!fileExists) {
      return null;
    }

    const content = await FileService.ReadFile(filePath);

    if (content === null) {
      return null;
    }

    const pathFromUser: string = filePath.substring(
      filePath.lastIndexOf("User") + 5,
      filePath.length
    );

    const arr: string[] = pathFromUser.indexOf("/")
      ? pathFromUser.split("/")
      : pathFromUser.split(path.sep);

    let gistName: string = "";

    arr.forEach((element, index) => {
      if (index < arr.length - 1) {
        gistName += element + "|";
      } else {
        gistName += element;
      }
    });

    const file: File = new File(fileName, content, filePath, gistName);
    return file;
  }

  public static async WriteFile(
    filePath: string,
    data: string
  ): Promise<boolean> {
    if (!data) {
      console.error(
        new Error(
          "Unable to write file. FilePath :" + filePath + " Data :" + data
        )
      );
      return false;
    }
    try {
      await fs.writeFile(filePath, data);
      return true;
    } catch (err) {
      console.error(err);
      return false;
    }
  }

  /**
   * Closes the editors showing filePath so that the file can be overwritten
   * without leaving an editor buffer behind the content on disk.
   * Returns false when the file must not be overwritten: it has unsaved
   * changes in any open document, or it could not be closed.
   */
  public static async CloseOpenFile(filePath: string): Promise<boolean> {
    const openDocuments = FileService.GetOpenDocuments(filePath);

    if (openDocuments.some(document => document.isDirty)) {
      return false;
    }

    const openEditors = vscode.window.visibleTextEditors.filter(editor => {
      return FileService.IsSamePath(editor.document.uri.fsPath, filePath);
    });

    for (const editor of openEditors) {
      await vscode.window.showTextDocument(editor.document, {
        preserveFocus: false,
        preview: false,
        viewColumn: editor.viewColumn
      });

      // The active editor is reported asynchronously, so make sure the editor
      // that is about to be closed is the active one before closing it.
      const activated = await FileService.WaitForActiveEditor(filePath);
      if (!activated) {
        return false;
      }

      await vscode.commands.executeCommand(
        "workbench.action.closeActiveEditor"
      );
    }

    // The close command can resolve without closing the document, for example
    // when a dirty document vetoes the close, so the caller must not write the
    // file before the document is really gone.
    return FileService.WaitForClosedFile(filePath);
  }

  public static async ListFiles(
    directory: string,
    customSettings: CustomConfig
  ): Promise<File[]> {
    function folderMatcher(file: string, stats: fs.Stats) {
      if (stats.isDirectory()) {
        return customSettings.ignoreUploadFolders.some(fold => {
          return file.split(path.sep).includes(fold);
        });
      }
      return false;
    }
    function fileExtensionMatcher(file: string, stats: fs.Stats) {
      if (stats.isDirectory()) {
        return false;
      }
      const ext = path.extname(file).slice(1);
      if (!customSettings.supportedFileExtensions.includes(ext)) {
        return true;
      }
      return false;
    }
    const files = await recursiveRead(directory, [
      ...customSettings.ignoreUploadFiles,
      folderMatcher,
      fileExtensionMatcher
    ]);
    return Promise.all(
      files.map(file => {
        return FileService.GetFile(file, path.basename(file));
      })
    );
  }

  public static async CreateDirTree(
    userFolder: string,
    fileName: string
  ): Promise<string> {
    let fullPath: string = userFolder;
    let result: string;

    let paths: string[] = null;
    if (fileName.indexOf("|") > -1) {
      paths = fileName.split("|");
    } else if (fileName.indexOf("//") > -1) {
      paths = fileName.split("//");
    } else if (fileName.indexOf("\\") > -1) {
      paths = fileName.split("\\");
    }

    if (paths != null) {
      for (let i = 0; i < paths.length - 1; i++) {
        const element = paths[i];
        fullPath += element + path.sep;
        await FileService.CreateDirectory(fullPath);
      }

      result = fullPath + paths[paths.length - 1];
      return result;
    } else {
      result = fullPath + fileName;

      return result;
    }
  }

  public static async DeleteFile(filePath: string): Promise<boolean> {
    try {
      const stat: boolean = await FileService.FileExists(filePath);
      if (stat) {
        await fs.unlink(filePath);
      }
      return true;
    } catch (err) {
      console.error("Unable to delete file. File Path is :" + filePath);
      return false;
    }
  }

  public static async FileExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath, fs.constants.F_OK);
      return true;
    } catch (err) {
      return false;
    }
  }

  public static async CreateDirectory(name: string): Promise<boolean> {
    try {
      await fs.mkdir(name);
      return true;
    } catch (err) {
      if (err.code === "EEXIST") {
        return false;
      }
      throw err;
    }
  }

  public static async GetCustomFile(
    filePath: string,
    fileName: string
  ): Promise<File> {
    const fileExists: boolean = await FileService.FileExists(filePath);

    if (!fileExists) {
      return null;
    }

    const content = await FileService.ReadFile(filePath);

    if (content === null) {
      return null;
    }

    // for identifing Customized Sync file
    const gistName: string = FileService.CUSTOMIZED_SYNC_PREFIX + fileName;

    const file: File = new File(fileName, content, filePath, gistName);
    return file;
  }

  public static async CreateCustomDirTree(filePath: string): Promise<string> {
    const dir = path.dirname(filePath);
    const fileExists = await FileService.FileExists(dir);

    if (!fileExists) {
      // mkdir recursively
      await fs.mkdirs(dir);
    }

    return filePath;
  }

  public static ExtractFileName(fullPath: string): string {
    return path.basename(fullPath);
  }

  public static ConcatPath(...filePaths: string[]): string {
    return filePaths.join(path.sep);
  }

  private static GetOpenDocuments(filePath: string): vscode.TextDocument[] {
    return vscode.workspace.textDocuments.filter(document => {
      return (
        document.uri.scheme === "file" &&
        !document.isClosed &&
        FileService.IsSamePath(document.uri.fsPath, filePath)
      );
    });
  }

  private static async WaitForActiveEditor(
    filePath: string,
    timeoutMilliseconds: number = 1000
  ): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started <= timeoutMilliseconds) {
      const activeEditor = vscode.window.activeTextEditor;
      if (
        activeEditor &&
        FileService.IsSamePath(activeEditor.document.uri.fsPath, filePath)
      ) {
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  }

  private static async WaitForClosedFile(
    filePath: string,
    timeoutMilliseconds: number = 1000
  ): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started <= timeoutMilliseconds) {
      const openDocuments = FileService.GetOpenDocuments(filePath);
      if (openDocuments.length === 0) {
        return true;
      }
      if (openDocuments.some(document => document.isDirty)) {
        return false;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return FileService.GetOpenDocuments(filePath).length === 0;
  }

  private static IsSamePath(firstPath: string, secondPath: string): boolean {
    const first = FileService.NormalizePath(firstPath);
    const second = FileService.NormalizePath(secondPath);
    return first === second;
  }

  private static NormalizePath(filePath: string): string {
    const normalizedPath = path.normalize(path.resolve(filePath));
    return process.platform === "win32"
      ? normalizedPath.toLowerCase()
      : normalizedPath;
  }
}
