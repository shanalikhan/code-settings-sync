import * as vscode from "vscode";

import { FileService } from "./file.service";
import {
  FileWriteAction,
  FileWritePlanner,
  IOpenDocumentState
} from "./fileWritePlanner";

export enum DownloadWriteOutcome {
  Written = "written",
  SkippedDirty = "skippedDirty"
}

/**
 * Writes a file received during download without breaking editor state.
 * Files that are not open are written straight to disk (the previous
 * behaviour). Files that are open are updated through the editor, so
 * the buffer and the disk never diverge and no "content on disk is
 * newer" conflict appears later (issue #396). Files with unsaved
 * changes are never overwritten; they are reported back as skipped so
 * the caller can warn the user.
 */
export class EditorFileService {
  public static async WriteDownloadedFile(
    filePath: string,
    content: string
  ): Promise<DownloadWriteOutcome> {
    const isWindows = process.platform === "win32";
    const documents = vscode.workspace.textDocuments.filter(
      doc => doc.uri.scheme === "file"
    );
    const index = FileWritePlanner.findOpenDocumentIndex(
      documents.map(doc => doc.fileName),
      filePath,
      isWindows
    );
    if (index === -1) {
      await FileService.WriteFile(filePath, content);
      return DownloadWriteOutcome.Written;
    }

    const document = documents[index];
    const state: IOpenDocumentState = {
      isDirty: document.isDirty,
      isOpen: true
    };
    const action = FileWritePlanner.planFileWrite(state);
    if (action === FileWriteAction.Skip) {
      return DownloadWriteOutcome.SkippedDirty;
    }

    if (document.getText() === content) {
      return DownloadWriteOutcome.Written;
    }
    const edit = new vscode.WorkspaceEdit();
    const fullRange = new vscode.Range(
      document.positionAt(0),
      document.positionAt(document.getText().length)
    );
    edit.replace(document.uri, fullRange, content);
    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied) {
      throw new Error(
        "Sync : Unable to update the open file in the editor. File: " + filePath
      );
    }
    const saved = await document.save();
    if (!saved) {
      throw new Error(
        "Sync : Unable to save the open file after updating it. File: " +
          filePath
      );
    }
    return DownloadWriteOutcome.Written;
  }
}
