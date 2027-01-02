"use strict";

import * as vscode from "vscode";
import localize from "../localize";
import { File, FileService } from "./file.service";
import { GitHubService } from "./github.service";

export interface IFileChange {
  file: File;
  /** The content that will be replaced, null if the file will be added. */
  before: string | null;
  /** The content that will be saved, null if the file will be deleted. */
  after: string | null;
}

const SCHEME = "code-settings-sync";

export class ReviewService {
  /**
   * Compares the local files with the files in the gist. Keybindings that are
   * only in the gist belong to another OS, so they are not deleted.
   */
  public static GetUploadChanges(
    files: File[],
    gistFiles: { [gistName: string]: { content: string } },
    cloudSettingsName: string
  ): IFileChange[] {
    const localFiles = new Map<string, File>();
    files.forEach(file => localFiles.set(file.gistName, file));

    const changes: IFileChange[] = [];
    localFiles.forEach((file, gistName) => {
      const before = gistFiles[gistName] ? gistFiles[gistName].content : null;
      // A gist cannot contain empty files.
      if (file.content !== "" && file.content !== before) {
        changes.push({ file, before, after: file.content });
      }
    });
    Object.keys(gistFiles).forEach(gistName => {
      if (
        !localFiles.has(gistName) &&
        !gistName.startsWith("keybindings") &&
        gistName !== cloudSettingsName
      ) {
        changes.push({
          file: new File(gistName, null, null, gistName),
          before: gistFiles[gistName].content,
          after: null
        });
      }
    });
    return changes;
  }

  /**
   * Lists the changes and opens a diff for every file that is selected, until
   * the user confirms or cancels.
   */
  public static async Confirm(
    changes: IFileChange[],
    confirmLabel: string
  ): Promise<boolean> {
    const contents = new Map<string, string>();
    const provider = vscode.workspace.registerTextDocumentContentProvider(
      SCHEME,
      { provideTextDocumentContent: uri => contents.get(uri.toString()) }
    );
    // VS Code keeps the content of open documents, so they need a new URI.
    const reviewId = Date.now();
    const createDocument = (gistName: string, side: string, text: string) => {
      const uri = vscode.Uri.file(`/${gistName}`).with({
        scheme: SCHEME,
        query: `${side}-${reviewId}`
      });
      contents.set(uri.toString(), text || "");
      return uri;
    };

    const items = [
      { label: `$(check) ${confirmLabel}`, description: "", change: null },
      ...changes.map(change => ({
        label: change.file.gistName.replace(
          FileService.CUSTOMIZED_SYNC_PREFIX,
          ""
        ),
        description: ReviewService.Describe(change),
        change
      }))
    ];

    try {
      while (true) {
        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: localize("common.prompt.reviewChanges"),
          ignoreFocusOut: true
        });
        if (!selected) {
          return false;
        }
        const { change, label, description } = selected;
        if (!change) {
          return true;
        }
        await vscode.commands.executeCommand(
          "vscode.diff",
          createDocument(change.file.gistName, "before", change.before),
          createDocument(change.file.gistName, "after", change.after),
          `${label} (${description})`,
          { preview: true, preserveFocus: true }
        );
      }
    } finally {
      provider.dispose();
    }
  }

  /**
   * Returns false if nothing should be uploaded, because the user cancelled or
   * because another machine has changed the gist in the meantime.
   */
  public static async ConfirmUpload(
    changes: IFileChange[],
    github: GitHubService,
    gist: { id: string; updated_at: string }
  ): Promise<boolean> {
    const confirmed = await ReviewService.Confirm(
      changes,
      localize("cmd.updateSettings.action.confirm", `${changes.length}`)
    );
    if (!confirmed) {
      vscode.window.setStatusBarMessage(
        localize("cmd.updateSettings.info.uploadCanceled"),
        3000
      );
      return false;
    }

    const latestGist = await github.ReadGist(gist.id);
    if (!latestGist) {
      return false;
    }
    if (latestGist.data.updated_at !== gist.updated_at) {
      vscode.window.showWarningMessage(
        localize("cmd.updateSettings.warning.gistChanged")
      );
      return false;
    }
    return true;
  }

  private static Describe(change: IFileChange): string {
    if (change.before === null) {
      return localize("common.change.added");
    }
    return change.after === null
      ? localize("common.change.deleted")
      : localize("common.change.modified");
  }
}
