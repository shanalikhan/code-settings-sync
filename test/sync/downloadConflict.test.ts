import { expect } from "chai";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

import Commons from "../../src/commons";
import { Environment } from "../../src/environmentPath";
import { GitHubService } from "../../src/service/github.service";
import { state } from "../../src/state";
import { Sync } from "../../src/sync";

const LOCAL_SETTINGS = `{
  "editor.fontSize": 12
}
`;

const LOCAL_SETTINGS_EDITED = `{
  "editor.fontSize": 14
}
`;

const DOWNLOADED_SETTINGS = `{
  "editor.fontSize": 16
}
`;

const LOCAL_KEYBINDINGS = `[
  {
    "key": "ctrl+alt+l",
    "command": "sync.upload"
  }
]
`;

const DOWNLOADED_KEYBINDINGS = `[
  {
    "key": "ctrl+alt+d",
    "command": "sync.download"
  }
]
`;

const LOCAL_LAUNCH = `{
  "version": "0.2.0"
}
`;

const DOWNLOADED_LAUNCH = `{
  "version": "0.2.0",
  "configurations": []
}
`;

const OLD_DATE = "2019-01-01T00:00:00.000Z";
const CLOUD_DATE = "2020-01-01T00:00:00.000Z";

function isSameFile(uri: vscode.Uri, filePath: string): boolean {
  return (
    uri.scheme === "file" &&
    path.resolve(uri.fsPath) === path.resolve(filePath)
  );
}

function openDocumentsFor(filePath: string): vscode.TextDocument[] {
  return vscode.workspace.textDocuments.filter(document => {
    return !document.isClosed && isSameFile(document.uri, filePath);
  });
}

function visibleEditorsFor(filePath: string): vscode.TextEditor[] {
  return vscode.window.visibleTextEditors.filter(editor => {
    return isSameFile(editor.document.uri, filePath);
  });
}

function localCustomSettings(): string {
  return JSON.stringify(
    {
      version: 343,
      token: "fake-token",
      lastUpload: OLD_DATE,
      lastDownload: OLD_DATE,
      customFiles: {},
      ignoreExtensions: [],
      universalKeybindings: false,
      hostName: null
    },
    null,
    4
  );
}

function wait(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function waitFor(
  condition: () => boolean,
  timeoutMilliseconds: number
): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMilliseconds) {
    if (condition()) {
      return true;
    }
    await wait(250);
  }
  return condition();
}

describe("Download with a synced file open in an editor (#396)", function() {
  this.timeout(120000);

  let tempFolder: string;
  let settingsPath: string;
  let keybindingsPath: string;
  let launchPath: string;
  let customSettingsPath: string;
  let originalReadGist: typeof GitHubService.prototype.ReadGist;
  let originalLogException: typeof Commons.LogException;
  let originalEnvironment: any;
  let originalCommons: any;

  before(async () => {
    tempFolder = fs.mkdtempSync(path.join(os.tmpdir(), "sync-396-"));
    settingsPath = path.join(tempFolder, "settings.json");
    keybindingsPath = path.join(tempFolder, "keybindings.json");
    launchPath = path.join(tempFolder, "launch.json");

    // The extension host runs the compiled sources, so the extension state is
    // assembled here instead of depending on the activation of the bundle.
    const extension = vscode.extensions.getExtension("Shan.code-settings-sync");
    originalEnvironment = state.environment;
    originalCommons = state.commons;

    (state as any).context = {
      extensionPath: extension
        ? extension.extensionPath
        : path.resolve(__dirname, "../../.."),
      globalState: {
        get: () => undefined,
        update: async () => undefined
      },
      globalStoragePath: path.join(tempFolder, "globalStorage")
    };
    (state as any).environment = new Environment();

    // Keep every download target inside the temporary folder.
    const environment: any = state.environment;
    environment.USER_FOLDER = tempFolder + path.sep;
    environment.FILE_SETTING = settingsPath;
    environment.FILE_LAUNCH = launchPath;
    environment.FILE_KEYBINDING = keybindingsPath;
    environment.FILE_LOCALE = path.join(tempFolder, "locale.json");
    environment.FILE_EXTENSION = path.join(tempFolder, "extensions.json");
    environment.FILE_CLOUDSETTINGS = path.join(tempFolder, "cloudSettings");
    customSettingsPath = path.join(tempFolder, "syncLocalSettings.json");
    environment.FILE_CUSTOMIZEDSETTINGS = customSettingsPath;
    environment.FILE_SYNC_LOCK = path.join(tempFolder, "sync.lock");
    environment.FOLDER_SNIPPETS = path.join(tempFolder, "snippets") + path.sep;

    fs.writeFileSync(settingsPath, LOCAL_SETTINGS);
    fs.writeFileSync(keybindingsPath, LOCAL_KEYBINDINGS);
    fs.writeFileSync(launchPath, LOCAL_LAUNCH);
    fs.writeFileSync(customSettingsPath, localCustomSettings());

    (state as any).commons = new Commons();

    await vscode.workspace
      .getConfiguration("sync")
      .update("gist", "fake-gist-id", true);

    // download() swallows exceptions, so make them visible in the test log.
    originalLogException = Commons.LogException;
    Commons.LogException = (err: any, message: string, show: boolean) => {
      console.log(
        "[#396] download failed: " + (err && err.stack ? err.stack : err)
      );
      return originalLogException(err, message, show);
    };

    originalReadGist = GitHubService.prototype.ReadGist;
    GitHubService.prototype.ReadGist = async () => {
      return {
        data: {
          public: false,
          files: {
            cloudSettings: {
              content: JSON.stringify({
                lastUpload: CLOUD_DATE,
                extensionVersion: "v3.4.3"
              })
            },
            "settings.json": { content: DOWNLOADED_SETTINGS },
            "keybindings.json": { content: DOWNLOADED_KEYBINDINGS },
            "launch.json": { content: DOWNLOADED_LAUNCH }
          }
        }
      } as any;
    };
  });

  after(async () => {
    if (originalReadGist) {
      GitHubService.prototype.ReadGist = originalReadGist;
    }
    if (originalLogException) {
      Commons.LogException = originalLogException;
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    (state as any).environment = originalEnvironment;
    (state as any).commons = originalCommons;
    if (tempFolder) {
      fs.removeSync(tempFolder);
    }
  });

  beforeEach(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await wait(1000);

    // Start every test from the local content, so that a file written by an
    // earlier download cannot make an assertion pass by accident.
    fs.writeFileSync(settingsPath, LOCAL_SETTINGS);
    fs.writeFileSync(keybindingsPath, LOCAL_KEYBINDINGS);
    fs.writeFileSync(launchPath, LOCAL_LAUNCH);

    // A download stores the cloud timestamp as lastDownload, which makes the
    // next download stop with "you already have the latest version".
    fs.writeFileSync(customSettingsPath, localCustomSettings());
    await wait(500);
  });

  it("should not overwrite a file that has unsaved changes in an editor", async () => {
    const document = await vscode.workspace.openTextDocument(settingsPath);
    await vscode.window.showTextDocument(document);

    // The user edits settings.json and does not save it.
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(0, 0, document.lineCount, 0),
      LOCAL_SETTINGS_EDITED
    );
    await vscode.workspace.applyEdit(edit);
    expect(document.isDirty).to.equal(true);

    await new Sync().download();

    const diskAfterDownload = fs.readFileSync(settingsPath, "utf8");
    console.log(
      "[#396] disk after download   : " + JSON.stringify(diskAfterDownload)
    );
    console.log(
      "[#396] buffer after download : " + JSON.stringify(document.getText())
    );
    console.log(
      "[#396] isDirty=" + document.isDirty + " isClosed=" + document.isClosed
    );

    expect(
      diskAfterDownload,
      "the download must not overwrite a file with unsaved editor changes"
    ).to.equal(LOCAL_SETTINGS);
    expect(
      document.isClosed,
      "the editor holding the unsaved changes must stay open"
    ).to.equal(false);
    expect(
      document.isDirty,
      "the unsaved changes must be kept in the editor"
    ).to.equal(true);

    // Give the editor time to notice a write that happened behind its back.
    await wait(3000);

    let saved = false;
    let saveError: string = null;
    try {
      saved = await document.save();
    } catch (err) {
      saveError = err.message;
    }
    console.log("[#396] document.save() => " + saved + " error=" + saveError);
    console.log(
      "[#396] disk after save       : " +
        JSON.stringify(fs.readFileSync(settingsPath, "utf8"))
    );

    expect(
      saved,
      "saving the editor buffer must not be rejected with 'The content on disk is newer'"
    ).to.equal(true);
    expect(
      fs.readFileSync(settingsPath, "utf8"),
      "the unsaved changes must reach the disk when the user saves"
    ).to.equal(LOCAL_SETTINGS_EDITED);
  });

  it("should close a clean editor before the downloaded content is written", async () => {
    // Open the file the way a user does, so that the extension host does not
    // keep a reference that would stop the document from being released.
    await vscode.commands.executeCommand(
      "vscode.open",
      vscode.Uri.file(keybindingsPath)
    );
    await wait(500);

    const editors = visibleEditorsFor(keybindingsPath);
    expect(editors.length).to.equal(1);
    const document = editors[0].document;
    expect(fs.readFileSync(keybindingsPath, "utf8")).to.equal(LOCAL_KEYBINDINGS);
    expect(document.getText()).to.equal(LOCAL_KEYBINDINGS);
    expect(document.isDirty).to.equal(false);

    await new Sync().download();

    const diskAfterDownload = fs.readFileSync(keybindingsPath, "utf8");
    // The extension host updates the visible editors asynchronously.
    const editorClosed = await waitFor(() => {
      return visibleEditorsFor(keybindingsPath).length === 0;
    }, 5000);
    // A document that is still open must not keep the old content around.
    const documentReleased = await waitFor(() => {
      return document.isClosed;
    }, 5000);

    console.log(
      "[#396] keybindings disk after download : " +
        JSON.stringify(diskAfterDownload)
    );
    console.log(
      "[#396] visible editors for keybindings  : " +
        visibleEditorsFor(keybindingsPath).length +
        " open documents: " +
        openDocumentsFor(keybindingsPath).length +
        " isClosed=" +
        document.isClosed +
        " buffer=" +
        JSON.stringify(document.getText())
    );

    expect(
      diskAfterDownload,
      "the downloaded content must be written to disk"
    ).to.equal(DOWNLOADED_KEYBINDINGS);
    expect(
      editorClosed,
      "the editor showing the file must be closed before the file is overwritten"
    ).to.equal(true);
    expect(
      documentReleased,
      "no editor buffer with the old content must be left behind"
    ).to.equal(true);
  });

  it("should skip a file that stays open in a hidden tab", async () => {
    const otherPath = path.join(tempFolder, "other.txt");
    fs.writeFileSync(otherPath, "other\n");

    // Open keybindings.json and then another file, so that keybindings.json
    // stays open in a tab that is not visible.
    await vscode.commands.executeCommand(
      "vscode.open",
      vscode.Uri.file(keybindingsPath)
    );
    await wait(500);
    await vscode.commands.executeCommand(
      "vscode.open",
      vscode.Uri.file(otherPath)
    );
    await wait(500);

    expect(visibleEditorsFor(keybindingsPath).length).to.equal(0);
    expect(openDocumentsFor(keybindingsPath).length).to.equal(1);

    await new Sync().download();

    const diskAfterDownload = fs.readFileSync(keybindingsPath, "utf8");
    console.log(
      "[#396] hidden tab disk after download : " +
        JSON.stringify(diskAfterDownload)
    );
    console.log(
      "[#396] hidden tab still open          : " +
        openDocumentsFor(keybindingsPath).length
    );

    expect(
      diskAfterDownload,
      "a file that could not be closed must not be overwritten"
    ).to.equal(LOCAL_KEYBINDINGS);
    expect(
      openDocumentsFor(keybindingsPath).length,
      "the document must stay open"
    ).to.equal(1);
  });

  it("should write a file that is not open in any editor", async () => {
    expect(
      openDocumentsFor(launchPath).length,
      "launch.json must not be open in this test"
    ).to.equal(0);
    expect(fs.readFileSync(launchPath, "utf8")).to.equal(LOCAL_LAUNCH);

    await new Sync().download();

    const diskAfterDownload = fs.readFileSync(launchPath, "utf8");
    console.log(
      "[#396] launch disk after download : " +
        JSON.stringify(diskAfterDownload)
    );

    expect(
      diskAfterDownload,
      "a file that is not open must be written directly"
    ).to.equal(DOWNLOADED_LAUNCH);
  });
});
