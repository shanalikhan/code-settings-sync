import * as vscode from "vscode";
import { SettingChange } from "./changePlan";
import localize from "./localize";

const scheme = "settings-sync-compare";
const documents = new Map<string, string>();
let revision = 0;

export function registerComparison(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: uri => documents.get(uri.toString()) || ""
    }),
    vscode.workspace.onDidCloseTextDocument(doc => {
      if (doc.uri.scheme === scheme) {
        documents.delete(doc.uri.toString());
      }
    })
  );
}

function label(change: SettingChange) {
  return change.before === undefined
    ? localize("compare.added")
    : change.after === undefined
    ? localize("compare.deleted")
    : localize("compare.modified");
}

export async function reviewSettings(changes: SettingChange[]) {
  const items = changes.map(change => ({
    label: change.name,
    description: label(change),
    change
  }));
  const item = await vscode.window.showQuickPick(items, {
    placeHolder: localize("compare.preview")
  });
  if (!item) {
    return;
  }
  await openComparison(item.change);
}

export async function openComparison(change: SettingChange) {
  revision++;
  const snapshot = (side: string, content: string | undefined) => {
    const uri = vscode.Uri.parse(
      scheme +
        ":/" +
        revision +
        "/" +
        side +
        "/" +
        encodeURIComponent(change.name)
    );
    documents.set(uri.toString(), content || "");
    return uri;
  };
  await vscode.commands.executeCommand(
    "vscode.diff",
    snapshot("gist", change.before),
    snapshot("local", change.after),
    localize("compare.title", change.name)
  );
}

export async function chooseUpload(changes: SettingChange[]) {
  const items = changes.map(change => ({
    label: change.name,
    description: label(change),
    picked: true,
    change
  }));
  const selected = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    placeHolder: localize("compare.select")
  });
  return selected && selected.map(item => item.change);
}
