import { vscodeStub } from "../../vscodeStub";

import { expect } from "chai";
import { EventEmitter } from "events";
import * as fs from "fs-extra";
import { createServer } from "http";
import { AddressInfo } from "net";
import { tmpdir } from "os";
import { join, relative, resolve } from "path";
import * as recursiveRead from "recursive-readdir";
import { runInNewContext } from "vm";
import * as chokidar from "vscode-chokidar";

import Commons from "../../../src/commons";
import { OsType, SyncMethod } from "../../../src/enums";
import { Environment } from "../../../src/environmentPath";
import { CustomConfig } from "../../../src/models/customConfig.model";
import { ExtensionConfig } from "../../../src/models/extensionConfig.model";
import { state } from "../../../src/state";
import { Sync } from "../../../src/sync";

const EXTENSION_ROOT = resolve(__dirname, "../../../..");
const SETTINGS = '{\r\n  "window.title": "Größe"\r\n}\r\n';

// Everything except for the "vscode" module and the file watcher is real: the
// tests start with the commands and compare the files on the disk.
describe("File system", function() {
  this.timeout(30000);

  const vscode: any = vscodeStub;
  const originalStub = { ...vscode };
  const originalWatch = chokidar.watch;
  let root: string;
  let folder: string;
  let errors: string[];
  let prompts: string[];
  let answer: string;
  let pickedItems: string[];
  let pickedFolder: string;
  let workspace: string;

  /** An installation of Code with its own User folder and extensions. */
  class Machine {
    public readonly settings = {
      ...new ExtensionConfig(),
      gist: "",
      quietSync: true
    };
    public extensions = ["code-settings-sync"];
    public panel: { html: string; send: (message: any) => Promise<void> };
    public output = "";
    public commons: Commons;
    public lastCommand: Promise<void>;
    public readonly userFolder: string;
    private readonly sync = new Sync();
    private readonly context: any;
    private environment: Environment;

    constructor(config: Partial<CustomConfig> = {}, os = OsType.Linux) {
      const path = fs.mkdtempSync(join(root, "pc-"));
      this.userFolder = join(path, "User");
      this.context = {
        extensionPath: EXTENSION_ROOT,
        globalStoragePath: join(this.userFolder, "globalStorage", "sync"),
        globalState: {
          get: (key: string) => key === "landingPage.dontShowThisAgain",
          update: async () => undefined
        }
      };
      fs.mkdirpSync(this.userFolder);
      this.use();
      this.environment = state.environment = new Environment();
      this.environment.OsType = os;
      this.write(
        "syncLocalSettings.json",
        JSON.stringify({
          version: Environment.CURRENT_VERSION,
          syncMethod: SyncMethod.FileSystem,
          folderPath: folder,
          autoUploadDelay: 0,
          ...config
        })
      );
    }

    public get config(): CustomConfig {
      return JSON.parse(this.read("syncLocalSettings.json"));
    }

    public write(name: string, content: string) {
      fs.outputFileSync(join(this.userFolder, name), content);
    }

    public read(name: string): string {
      return fs.readFileSync(join(this.userFolder, name), "utf8");
    }

    public async start() {
      this.use();
      await this.sync.bootstrap();
      this.commons = state.commons;
      if (!this.commons.autoUploadService) {
        await this.commons.InitializeAutoUpload();
      }
    }

    public async run(action: "upload" | "download" | "advance") {
      if (!this.commons) {
        await this.start();
      }
      this.use();
      await this.sync[action]();
    }

    /** Calls the listener for changes in the User folder. */
    public async notifyChange(name: string) {
      const { watcher } = this.commons.autoUploadService as any;
      const path = join(this.userFolder, name);
      await Promise.all(watcher.listeners("change").map(call => call(path)));
      await this.lastCommand;
    }

    private use() {
      state.context = this.context;
      state.environment = this.environment;
      state.commons = this.commons;
      Object.assign(vscode, {
        ViewColumn: { One: 1 },
        Uri: {
          file: (path: string) => ({ fsPath: path, with: () => "resource" })
        },
        commands: {
          executeCommand: (command: string, argument: string) =>
            (this.lastCommand = this.execute(command, argument))
        },
        extensions: {
          ...originalStub.extensions,
          onDidChange: () => undefined,
          all: this.extensions.map(name => ({
            id: `test.${name}`,
            extensionPath: join(root, "extensions", name),
            packageJSON: { name, publisher: "test", version: "1.0.0" }
          }))
        },
        window: {
          ...originalStub.window,
          state: { focused: true },
          showInformationMessage: async (message: string) => {
            prompts.push(message);
            return answer;
          },
          showErrorMessage: async (message: string) => {
            errors.push(message);
          },
          showOpenDialog: async () =>
            pickedFolder && [{ fsPath: pickedFolder }],
          showQuickPick: async () => pickedItems.shift(),
          createOutputChannel: () => ({
            append: (text: string) => (this.output += text),
            appendLine: (text: string) => (this.output += text + "\n"),
            clear: () => (this.output = ""),
            show: () => undefined
          }),
          createWebviewPanel: () => {
            const machine = this;
            this.panel = { html: "", send: undefined };
            return {
              onDidDispose: () => undefined,
              webview: {
                set html(html: string) {
                  machine.panel.html = html;
                },
                onDidReceiveMessage: (listener: any) =>
                  (this.panel.send = listener)
              }
            };
          }
        },
        workspace: {
          rootPath: workspace,
          getConfiguration: (section: string) => ({
            get: (key: string) =>
              section === "sync" ? this.settings[key] : undefined,
            update: async (key: string, value: any) => {
              this.settings[key] = value;
            }
          })
        }
      });
    }

    private async execute(command: string, argument: string) {
      const [, name] = (argument || "").split(".");
      switch (command) {
        case "extension.updateSettings":
          return this.sync.upload(argument);
        case "extension.downloadSettings":
          return this.sync.download();
        case "workbench.extensions.installExtension":
          this.extensions.push(name);
          return;
        case "workbench.extensions.uninstallExtension":
          this.extensions = this.extensions.filter(item => item !== name);
          return;
        default:
          throw new Error(`Unexpected command ${command}`);
      }
    }
  }

  const listFiles = async () =>
    (await recursiveRead(folder))
      .map(path => relative(folder, path).replace(/\\/g, "/"))
      .sort();
  const readFile = (name: string) =>
    fs.readFileSync(join(folder, name), "utf8");
  const writeFile = (name: string, content: string) =>
    fs.outputFileSync(join(folder, name), content);

  before(() => {
    (chokidar as any).watch = () => new EventEmitter();
  });

  after(() => {
    (chokidar as any).watch = originalWatch;
  });

  beforeEach(() => {
    root = fs.mkdtempSync(join(tmpdir(), "settings-sync-test-"));
    folder = join(root, "My $& `Drive`");
    fs.mkdirpSync(folder);
    errors = [];
    prompts = [];
    answer = undefined;
    pickedItems = [];
    pickedFolder = undefined;
    workspace = undefined;
    Commons.outputChannel = null;
  });

  afterEach(() => {
    Object.assign(vscode, originalStub);
    fs.removeSync(root);
  });

  it("should transfer settings, snippets, extensions and custom files", async () => {
    const from = new Machine({
      customFiles: { ".eslintrc": join(root, "from.eslintrc") }
    });
    fs.writeFileSync(join(root, "from.eslintrc"), "custom");
    from.write("settings.json", SETTINGS);
    from.write("snippets/c.json", '{ "c": 1 }');
    from.write("snippets/ä b.code-snippets", "{}");
    from.extensions.push("added");
    await from.run("upload");

    expect(await listFiles()).to.eql([
      "vscode/CustomFiles/.eslintrc",
      "vscode/User/extensions.json",
      "vscode/User/settings.json",
      "vscode/User/snippets/c.json",
      "vscode/User/snippets/ä b.code-snippets"
    ]);
    expect(readFile("vscode/User/settings.json")).to.equal(SETTINGS);

    const to = new Machine({
      customFiles: { ".eslintrc": join(root, "to", ".eslintrc") }
    });
    to.write("settings.json", "{}");
    to.extensions.push("removed");
    await to.run("download");

    expect(to.read("settings.json")).to.equal(SETTINGS);
    expect(to.read("snippets/c.json")).to.equal('{ "c": 1 }');
    expect(to.read("snippets/ä b.code-snippets")).to.equal("{}");
    expect(fs.readFileSync(join(root, "to", ".eslintrc"), "utf8")).to.equal(
      "custom"
    );
    expect(to.extensions).to.eql(["code-settings-sync", "added"]);
    expect(prompts).to.eql([]);
    expect(errors).to.eql([]);
  });

  it("should use pragmas and the keybindings of the operating system", async () => {
    const linux = new Machine();
    linux.write(
      "settings.json",
      '{\n  // @sync os=linux\n  "a": 1,\n  // @sync os=mac\n  // "b": 2,\n  "c": 3\n}'
    );
    linux.write("keybindings.json", '[{ "key": "ctrl+a" }]');
    await linux.run("upload");

    const mac = new Machine({}, OsType.Mac);
    mac.write("settings.json", "{}");
    await mac.run("download");
    expect(mac.read("settings.json")).to.match(/\/\/ "a": 1/);
    expect(mac.read("settings.json")).to.match(/^ +"b": 2/m);

    mac.write("keybindings.json", '[{ "key": "cmd+a" }]');
    await mac.run("upload");
    expect(readFile("vscode/User/keybindings.json")).to.contain("ctrl");
    expect(readFile("vscode/User/keybindingsMac.json")).to.contain("cmd");

    await linux.run("download");
    expect(linux.read("keybindings.json")).to.contain("ctrl");
    expect(prompts).to.eql([]);
    expect(errors).to.eql([]);
  });

  it("should replace its own files and leave others alone", async () => {
    writeFile("README.md", "readme");
    writeFile("vscode/other.json", "{}");
    writeFile("vscode/User/desktop.ini", "system");
    writeFile("vscode/CustomFiles/.DS_Store", "system");
    const machine = new Machine();
    machine.write("settings.json", '{ "a": 1 }');
    machine.write("snippets/c.json", "{}");
    await machine.run("upload");
    expect(prompts).to.eql([]);

    const modified = () =>
      fs.statSync(join(folder, "vscode/User/settings.json")).mtimeMs;
    const before = modified();
    fs.removeSync(join(machine.userFolder, "snippets/c.json"));
    await machine.run("upload");
    await machine.run("upload");
    expect(modified()).to.equal(before);
    expect(await listFiles()).to.have.members([
      "README.md",
      "vscode/other.json",
      "vscode/CustomFiles/.DS_Store",
      "vscode/User/desktop.ini",
      "vscode/User/extensions.json",
      "vscode/User/settings.json"
    ]);

    machine.settings.forceDownload = true;
    await machine.run("download");
    expect(fs.existsSync(join(machine.userFolder, "desktop.ini"))).to.equal(
      false
    );
    expect(prompts).to.eql([]);
    expect(errors).to.eql([]);
  });

  it("should ask before replacing settings that were not downloaded", async () => {
    const first = new Machine();
    first.write("settings.json", '{ "a": 1 }');
    await first.run("upload");

    const second = new Machine();
    second.write("settings.json", '{ "a": 2 }');
    answer = "No";
    await second.run("upload");
    expect(prompts.length).to.equal(1);
    expect(readFile("vscode/User/settings.json")).to.contain("1");

    answer = "Yes";
    await second.run("upload");
    expect(prompts.length).to.equal(2);
    expect(readFile("vscode/User/settings.json")).to.contain("2");

    first.write("settings.json", '{ "a": 3 }');
    first.settings.forceUpload = true;
    await first.run("upload");
    expect(prompts.length).to.equal(2);
    expect(readFile("vscode/User/settings.json")).to.contain("3");
    expect(errors).to.eql([]);
  });

  it("should only download changes unless it is forced", async () => {
    const machine = new Machine();
    machine.write("settings.json", '{ "a": 1 }');
    await machine.run("upload");
    machine.write("settings.json", '{ "a": 2 }');
    await machine.run("download");
    expect(machine.read("settings.json")).to.equal('{ "a": 2 }');

    machine.settings.forceDownload = true;
    await machine.run("download");
    expect(machine.read("settings.json")).to.equal('{ "a": 1 }');
    machine.settings.forceDownload = false;

    // Edited by hand, or not synchronized by the cloud storage until now.
    writeFile("vscode/User/snippets/late.json", '{ "late": 1 }');
    await machine.run("download");
    expect(machine.read("snippets/late.json")).to.equal('{ "late": 1 }');
    expect(errors).to.eql([]);
  });

  it("should report folders that can not be used", async () => {
    const expectError = async (
      path: string,
      message: string,
      machine = new Machine({ folderPath: path })
    ) => {
      machine.write("settings.json", "{}");
      await machine.run("upload");
      expect(errors.pop()).to.contain(message);
      await machine.run("download");
      expect(errors.pop()).to.contain(message);
      expect(errors).to.eql([]);
    };
    await expectError("relative", "has to be absolute");
    await expectError(join(root, "missing"), "was not found");
    expect(fs.existsSync(join(root, "missing"))).to.equal(false);

    const inside = new Machine();
    const backup = join(inside.userFolder, "backup");
    fs.mkdirSync(backup);
    inside.write(
      "syncLocalSettings.json",
      JSON.stringify({ ...inside.config, folderPath: backup })
    );
    await expectError(backup, "User folder", inside);

    // The User folder is a link to where the settings would be stored.
    const linked = new Machine();
    const target = join(folder, "vscode", "User");
    fs.moveSync(linked.userFolder, target);
    fs.symlinkSync(target, linked.userFolder, "junction");
    await expectError(folder, "User folder", linked);
    expect(linked.read("settings.json")).to.equal("{}");
  });

  it("should report an empty folder", async () => {
    const machine = new Machine();
    await machine.run("download");
    expect(errors.length).to.equal(1);
    expect(errors[0]).to.contain("There are no settings");
  });

  it("should report a failed upload and not leave temporary files", async () => {
    const machine = new Machine();
    machine.write("settings.json", "{}");
    // Can not be replaced with a file.
    writeFile("vscode/User/settings.json/file", "");
    await machine.run("upload");
    expect(errors.length).to.equal(1);
    expect((await listFiles()).filter(name => name.endsWith(".tmp"))).to.eql(
      []
    );
    expect(machine.config).to.not.have.property("folderHash");
  });

  it("should upload changes automatically, also if nothing had to be done", async () => {
    const machine = new Machine({ downloadPublicGist: true });
    machine.settings.autoUpload = true;
    machine.write("settings.json", '{ "a": 1 }');
    await machine.start();
    for (const value of ["2", "2", "3"]) {
      machine.write("settings.json", `{ "a": ${value} }`);
      await machine.notifyChange("settings.json");
      expect(readFile("vscode/User/settings.json")).to.contain(value);
    }
    expect(errors).to.eql([]);
  });

  it("should download automatically when Code is started", async () => {
    writeFile("vscode/User/settings.json", '{ "a": 1 }');
    const machine = new Machine();
    machine.settings.autoDownload = true;
    await machine.start();
    await machine.lastCommand;
    expect(machine.read("settings.json")).to.equal('{ "a": 1 }');
    expect(errors).to.eql([]);
  });

  it("should show the folder in the summary", async () => {
    const machine = new Machine();
    machine.settings.quietSync = false;
    machine.write("settings.json", "{}");
    await machine.run("upload");
    expect(machine.output).to.contain(`Folder: ${folder}`);
    expect(machine.output).to.contain("settings.json > settings.json");
    expect(machine.output).to.not.contain("Gist");
  });

  it("should select the folder in the advanced options", async () => {
    const machine = new Machine({
      syncMethod: SyncMethod.Gist,
      folderPath: ""
    });
    machine.write("settings.json", "{}");
    const option = "Sync: Choose Gist or File System";
    pickedItems = [option, "File System"];
    await machine.run("advance");
    expect(machine.config.syncMethod).to.equal(SyncMethod.Gist);

    pickedItems = [option, "File System"];
    pickedFolder = folder;
    await machine.run("advance");
    await machine.run("upload");
    expect(readFile("vscode/User/settings.json")).to.equal("{}");
    expect(errors).to.eql([]);
  });

  it("should import a custom file into the workspace", async () => {
    writeFile("vscode/CustomFiles/.eslintrc", "custom");
    workspace = join(root, "workspace");
    fs.mkdirSync(workspace);
    pickedItems = ["Sync: Import Custom Sync File to workspace", ".eslintrc"];
    await new Machine().run("advance");
    expect(fs.readFileSync(join(workspace, ".eslintrc"), "utf8")).to.equal(
      "custom"
    );
    expect(errors).to.eql([]);
  });

  it("should be configurable on the settings page", async () => {
    const machine = new Machine({
      syncMethod: SyncMethod.Gist,
      folderPath: ""
    });
    machine.write("settings.json", "{}");
    await machine.start();
    const panel = () => {
      const script = machine.panel.html.match(
        /<script defer>([^]*?)<\/script>/
      )[1];
      return runInNewContext(`${script}; globalData`);
    };
    machine.commons.webviewService.OpenSettingsPage(
      await machine.commons.GetCustomSettings(),
      machine.commons.GetSettings()
    );

    pickedFolder = machine.userFolder;
    await machine.panel.send("selectFolder");
    expect(errors.pop()).to.contain("User folder");
    expect(machine.config.syncMethod).to.equal(SyncMethod.Gist);

    pickedFolder = folder;
    await machine.panel.send("selectFolder");
    expect(machine.config.syncMethod).to.equal(SyncMethod.FileSystem);
    expect(machine.config.folderPath).to.equal(folder);
    expect(panel().folderPath).to.equal(folder);

    // A change on the page must not restore the settings it was opened with.
    await machine.run("upload");
    const { folderHash } = machine.config;
    expect(folderHash).to.be.a("string");
    await machine.panel.send({
      command: "hostName",
      text: "office",
      type: "global"
    });
    expect(machine.config).to.include({
      folderHash,
      folderPath: folder,
      hostName: "office"
    });
    expect(errors).to.eql([]);
  });

  it("should continue with the upload after selecting a folder", async () => {
    const machine = new Machine({ folderPath: "" });
    machine.write("settings.json", "{}");
    pickedFolder = folder;
    await machine.run("upload");
    expect(readFile("vscode/User/settings.json")).to.equal("{}");
    expect(errors).to.eql([]);
  });

  it("should be possible to return to the gist", async () => {
    let files: any = {};
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", chunk => (body += chunk));
      req.on("end", () => {
        if (body) {
          files = JSON.parse(body).files;
        }
        const owner = { login: "user" };
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify(
            req.url === "/user" ? owner : { id: "gist", owner, files }
          )
        );
      });
    });
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    try {
      const { port } = server.address() as AddressInfo;
      const machine = new Machine({
        githubEnterpriseUrl: `http://127.0.0.1:${port}`,
        token: "token",
        lastDownload: new Date()
      });
      machine.settings.gist = "gist";
      machine.write("settings.json", '{ "a": 1 }');
      await machine.run("upload");

      pickedItems = ["GitHub Gist"];
      await machine.commons.SelectSyncMethod();
      machine.write("settings.json", '{ "a": 2 }');
      await machine.run("upload");
      expect(Object.keys(files)).to.have.members([
        "cloudSettings",
        "extensions.json",
        "settings.json"
      ]);
      expect(readFile("vscode/User/settings.json")).to.contain("1");

      // The local settings are replaced, so the folder is not up to date.
      machine.settings.forceDownload = true;
      await machine.run("download");
      machine.settings.forceDownload = false;
      pickedItems = ["File System"];
      pickedFolder = folder;
      await machine.commons.SelectSyncMethod();
      await machine.run("download");
      expect(machine.read("settings.json")).to.equal('{ "a": 1 }');
      expect(errors).to.eql([]);
    } finally {
      await new Promise(done => server.close(done));
    }
  });
});
