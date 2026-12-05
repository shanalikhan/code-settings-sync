/**
 * Decide how a downloaded file should be written when it may already be
 * open in the editor. Writing straight to disk while the file is open
 * makes the editor model diverge from the disk content, and the user is
 * later hit with a "content on disk is newer" conflict (issue #396).
 *
 * This module is pure: it does not import "vscode", so it can be unit
 * tested with the existing mocha setup. The thin vscode-coupled layer
 * lives in editorFile.service.ts.
 */

export enum FileWriteAction {
  // File is not open in any editor: write it straight to disk.
  Disk = "disk",
  // File is open and has no unsaved changes: update it through the
  // editor so the buffer and the disk content stay in sync.
  Editor = "editor",
  // File is open with unsaved changes: never overwrite it silently.
  Skip = "skip"
}

export interface IOpenDocumentState {
  isOpen: boolean;
  isDirty: boolean;
}

export class FileWritePlanner {
  /**
   * Pick the write strategy for one downloaded file.
   */
  public static planFileWrite(state: IOpenDocumentState): FileWriteAction {
    if (!state.isOpen) {
      return FileWriteAction.Disk;
    }
    if (state.isDirty) {
      return FileWriteAction.Skip;
    }
    return FileWriteAction.Editor;
  }

  /**
   * Normalize a path so two spellings of the same file compare equal:
   * backslashes become forward slashes, duplicate separators collapse,
   * a trailing separator is dropped, and on Windows the comparison is
   * case-insensitive.
   */
  public static normalizePathForCompare(
    filePath: string,
    isWindows: boolean
  ): string {
    let normalized = filePath.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
    if (normalized.length > 1 && normalized.endsWith("/")) {
      normalized = normalized.substring(0, normalized.length - 1);
    }
    if (isWindows) {
      normalized = normalized.toLowerCase();
    }
    return normalized;
  }

  /**
   * Find the index of targetPath inside the list of open document paths,
   * or -1 when the file is not open.
   */
  public static findOpenDocumentIndex(
    openDocumentPaths: string[],
    targetPath: string,
    isWindows: boolean
  ): number {
    const target = FileWritePlanner.normalizePathForCompare(
      targetPath,
      isWindows
    );
    for (let i = 0; i < openDocumentPaths.length; i++) {
      const candidate = FileWritePlanner.normalizePathForCompare(
        openDocumentPaths[i],
        isWindows
      );
      if (candidate === target) {
        return i;
      }
    }
    return -1;
  }
}
