import { vscodeStub } from "../../vscodeStub";

import { expect } from "chai";
import * as fs from "fs-extra";
import { createServer, Server } from "http";
import { AddressInfo } from "net";
import { tmpdir } from "os";
import { join, sep } from "path";

import Commons from "../../../src/commons";
import { OsType } from "../../../src/enums";
import { CustomConfig } from "../../../src/models/customConfig.model";
import { ExtensionConfig } from "../../../src/models/extensionConfig.model";
import { state } from "../../../src/state";
import { Sync } from "../../../src/sync";

const SNIPPET = process.platform === "win32" ? "snippets\\" : "snippets|";
const SETTINGS = '{\n  "editor.fontSize": 14\n}';

function extensionsJson(...names: string[]): string {
  return JSON.stringify(
    names.map(name => ({
      metadata: { publisherId: `a.${name}`, publisherDisplayName: "a" },
      name,
      publisher: "a",
      version: "1.0.0"
    })),
    undefined,
    2
  );
}

describe("Review changes", function() {
  this.timeout(20000);

  const original = { ...vscodeStub, window: { ...vscodeStub.window } };
  const logException = Commons.LogException;
  let server: Server;
  let gist: any;
  let patches: any[];
  let root: string;
  let customConfig: CustomConfig;
  let extConfig: ExtensionConfig;
  let errors: any[];
  let warnings: string[];
  let summary: string[];
  let commands: string[];
  let watching: boolean;
  /** What the user selects, one entry for every time the list is shown. */
  let selections: Array<(items: any[]) => any>;
  let lists: string[][];
  let diffs: Array<{ title: string; before: string; after: string }>;

  const upload = (items: any[]) => items[0];
  const cancel = () => undefined;
  const file = (name: string) => (items: any[]) =>
    items.find(({ label }) => label === name);

  const local = (name: string) => join(root, "User", name);
  const setGist = (files: { [name: string]: string }) => {
    gist.files = {};
    Object.keys(files).forEach(
      name => (gist.files[name] = { content: files[name] })
    );
  };
  const gistContents = () => {
    const contents = {};
    Object.keys(gist.files)
      .filter(name => name !== "cloudSettings")
      .forEach(name => (contents[name] = gist.files[name].content));
    return contents;
  };
  const section = (title: string) => {
    const start = summary.indexOf(title) + 1;
    return start === 0
      ? null
      : summary.slice(
          start,
          summary.findIndex((l, i) => i > start && !l)
        );
  };

  before(done => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", chunk => (body += chunk));
      req.on("end", () => {
        if (req.method === "POST") {
          setGist({});
          Object.assign(gist.files, JSON.parse(body).files);
        } else if (req.method === "PATCH") {
          // Like GitHub: null deletes a file, files that are not sent stay.
          const patch = JSON.parse(body);
          patches.push(patch);
          Object.keys(patch.files).forEach(name => {
            if (patch.files[name] === null) {
              delete gist.files[name];
            } else {
              gist.files[name] = patch.files[name];
            }
          });
        }
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(req.url === "/user" ? gist.owner : gist));
      });
    }).listen(0, "127.0.0.1", done);
  });

  after(done => {
    Object.assign(vscodeStub, original);
    Commons.LogException = logException;
    Commons.outputChannel = null;
    server.close(done);
  });

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), "settings-sync-"));
    await fs.outputFile(local("settings.json"), SETTINGS);
    await fs.outputFile(local("locale.json"), "{}");
    await fs.outputFile(local("syncLocalSettings.json"), "{}");

    gist = {
      id: "gist",
      owner: { login: "user" },
      public: false,
      updated_at: "2020-01-01T00:00:00Z",
      files: {}
    };
    patches = [];
    errors = [];
    warnings = [];
    summary = [];
    commands = [];
    selections = [];
    lists = [];
    diffs = [];
    watching = true;

    customConfig = new CustomConfig();
    customConfig.token = "token";
    customConfig.lastDownload = new Date();
    const { port } = server.address() as AddressInfo;
    customConfig.githubEnterpriseUrl = `http://127.0.0.1:${port}`;
    extConfig = new ExtensionConfig();
    extConfig.gist = gist.id;
    extConfig.autoUpload = true;

    state.environment = {
      OsType: OsType.Windows,
      USER_FOLDER: join(root, "User") + sep,
      FILE_CUSTOMIZEDSETTINGS: local("syncLocalSettings.json"),
      FILE_EXTENSION_NAME: "extensions.json",
      FILE_SETTING_NAME: "settings.json",
      FILE_KEYBINDING_NAME: "keybindings.json",
      FILE_KEYBINDING_DEFAULT: "keybindings.json",
      FILE_KEYBINDING_MAC: "keybindingsMac.json",
      FILE_CLOUDSETTINGS_NAME: "cloudSettings"
    } as any;
    state.commons = {
      InitalizeSettings: async () => ({ customConfig, extConfig }),
      HandleStopWatching: async () => (watching = false),
      HandleStartWatching: async () => (watching = true),
      SaveSettings: async () => true,
      SetCustomSettings: async () => true,
      ShowSummaryOutput: Commons.prototype.ShowSummaryOutput
    } as any;
    Commons.LogException = (error, message) => errors.push(error || message);
    Commons.outputChannel = null;

    let provider: any;
    const stub: any = vscodeStub;
    stub.extensions = {
      ...original.extensions,
      all: ["one", "two"].map(name => ({
        id: `a.${name}`,
        packageJSON: { name, publisher: "a", version: "1.0.0" }
      }))
    };
    stub.Uri = {
      file: (path: string) => ({
        with: ({ scheme, query }) => ({
          toString: () => `${scheme}:${path}?${query}`
        })
      })
    };
    stub.workspace = {
      ...original.workspace,
      registerTextDocumentContentProvider: (_: string, value: any) => {
        provider = value;
        return { dispose: () => (provider = null) };
      }
    };
    stub.commands = {
      executeCommand: async (command: string, ...args: any[]) => {
        if (command !== "vscode.diff") {
          commands.push(`${command.split(".").pop()} ${args[0]}`);
          return;
        }
        diffs.push({
          title: args[2],
          before: provider.provideTextDocumentContent(args[0]),
          after: provider.provideTextDocumentContent(args[1])
        });
      }
    };
    Object.assign(stub.window, {
      showWarningMessage: async (message: string) => warnings.push(message),
      showQuickPick: async (items: any[]) => {
        lists.push(
          items.map(({ label, description }) => `${label} ${description}`)
        );
        if (selections.length === 0) {
          throw new Error("Unexpected review");
        }
        return selections.shift()(items);
      },
      createOutputChannel: () => ({
        append: () => undefined,
        appendLine: (line: string) => summary.push(line),
        clear: () => undefined,
        show: () => undefined
      })
    });
  });

  afterEach(async () => {
    await fs.remove(root);
    expect(errors).to.eql([]);
    expect(selections).to.eql([]);
  });

  describe("Upload", () => {
    beforeEach(async () => {
      await fs.outputFile(local("snippets/new.json"), '{ "new": 1 }');
      setGist({
        "settings.json": '{\n  "editor.fontSize": 12\n}',
        "locale.json": "{}",
        "extensions.json": extensionsJson("two", "three"),
        "keybindingsMac.json": "[]",
        "tasks.json": '{ "old": 1 }',
        cloudSettings: "{}"
      });
    });

    it("should show the changes and only upload those", async () => {
      selections = [
        file("settings.json"),
        file("tasks.json"),
        file(`${SNIPPET}new.json`),
        upload
      ];
      await new Sync().upload();

      expect(lists[0]).to.have.members([
        "$(check) Upload changes (4) ",
        "extensions.json modified",
        "settings.json modified",
        `${SNIPPET}new.json added`,
        "tasks.json deleted"
      ]);
      expect(diffs).to.eql([
        {
          title: "settings.json (modified)",
          before: '{\n  "editor.fontSize": 12\n}',
          after: SETTINGS
        },
        {
          title: "tasks.json (deleted)",
          before: '{ "old": 1 }',
          after: ""
        },
        {
          title: `${SNIPPET}new.json (added)`,
          before: "",
          after: '{ "new": 1 }'
        }
      ]);

      expect(patches.length).to.equal(1);
      expect(patches[0].files).to.have.all.keys(
        "extensions.json",
        "settings.json",
        `${SNIPPET}new.json`,
        "tasks.json",
        "cloudSettings"
      );
      expect(gistContents()).to.eql({
        "settings.json": SETTINGS,
        "locale.json": "{}",
        "extensions.json": extensionsJson("one", "two"),
        "keybindingsMac.json": "[]",
        [`${SNIPPET}new.json`]: '{ "new": 1 }'
      });
      expect(watching).to.equal(true);
    });

    it("should only show the changes in the summary", async () => {
      selections = [upload];
      await new Sync().upload();
      expect(section("Files Uploaded:")).to.have.members([
        "  extensions.json > extensions.json",
        "  settings.json > settings.json",
        `  new.json > ${SNIPPET}new.json`
      ]);
      expect(section("Files Deleted From Gist:")).to.eql(["  tasks.json"]);
      expect(section("Extensions Added / Updated:")[0]).to.equal(
        "  one v1.0.0"
      );
      expect(summary).to.not.include("  two v1.0.0");
      expect(section("Extensions Removed:")).to.eql(["  three v1.0.0"]);
    });

    it("should not upload anything if the review is cancelled", async () => {
      selections = [file("settings.json"), cancel];
      await new Sync().upload();
      expect(patches).to.eql([]);
      expect(summary).to.eql([]);
      expect(watching).to.equal(true);
    });

    it("should not upload anything if the gist changes during the review", async () => {
      selections = [
        items => {
          gist.updated_at = "2020-01-01T00:01:00Z";
          return items[0];
        }
      ];
      await new Sync().upload();
      expect(patches).to.eql([]);
      expect(warnings.length).to.equal(1);
      expect(watching).to.equal(true);
    });

    it("should upload if the only change is a deleted file", async () => {
      await new Sync().upload("forceUpdate");
      await fs.remove(local("snippets"));
      patches = [];
      selections = [upload];
      await new Sync().upload();
      expect(lists).to.eql([
        ["$(check) Upload changes (1) ", `${SNIPPET}new.json deleted`]
      ]);
      expect(patches[0].files[`${SNIPPET}new.json`]).to.equal(null);
      expect(patches[0].files).to.have.all.keys(
        `${SNIPPET}new.json`,
        "cloudSettings"
      );
    });

    it("should not ask or upload if there are no changes", async () => {
      await new Sync().upload("forceUpdate");
      patches = [];
      await new Sync().upload();
      expect(patches).to.eql([]);
    });

    it("should only upload the time if it is forced without changes", async () => {
      await new Sync().upload("forceUpdate");
      patches = [];
      summary = [];
      extConfig.forceUpload = true;
      await new Sync().upload();
      expect(Object.keys(patches[0].files)).to.eql(["cloudSettings"]);
      expect(section("Files Uploaded:")).to.eql(["  No files changed."]);
    });

    it("should not ask during an auto upload or if it is turned off", async () => {
      await new Sync().upload("forceUpdate");
      await fs.outputFile(local("locale.json"), '{ "locale": "de" }');
      extConfig.reviewChanges = false;
      await new Sync().upload();
      expect(patches.length).to.equal(2);
      expect(patches[1].files).to.have.all.keys("locale.json", "cloudSettings");
    });

    it("should upload everything to a new gist without asking", async () => {
      extConfig.gist = "";
      await new Sync().upload();
      expect(gistContents()).to.eql({
        "settings.json": SETTINGS,
        "locale.json": "{}",
        "extensions.json": extensionsJson("one", "two"),
        "keybindings.json": "// Empty",
        "keybindingsMac.json": "// Empty",
        [`${SNIPPET}new.json`]: '{ "new": 1 }'
      });
      expect(section("Files Uploaded:").length).to.equal(4);
      expect(section("Files Deleted From Gist:")).to.equal(null);
    });
  });

  describe("Download", () => {
    const SETTINGS_ONLINE = '{\n  "editor.fontSize": 16\n}';

    beforeEach(() => {
      setGist({
        "settings.json": SETTINGS_ONLINE,
        "locale.json": "{}",
        "extensions.json": extensionsJson("two", "three"),
        "keybindingsMac.json": "[]",
        "snippets|new.json": '{ "new": 1 }',
        cloudSettings: JSON.stringify({ lastUpload: "2020-01-01T00:00:00Z" })
      });
    });

    it("should show the changes and only write those", async () => {
      const unchanged = new Date("2001-01-01T00:00:00Z");
      await fs.utimes(local("locale.json"), unchanged, unchanged);
      selections = [
        file("settings.json"),
        file("extensions.json"),
        items => items[0]
      ];
      await new Sync().download();

      expect(lists[0]).to.eql([
        "$(check) Download changes (3) ",
        "settings.json modified",
        "extensions.json modified",
        "snippets|new.json added"
      ]);
      expect(diffs).to.eql([
        {
          title: "settings.json (modified)",
          before: SETTINGS,
          after: SETTINGS_ONLINE
        },
        {
          title: "extensions.json (modified)",
          before: extensionsJson("one", "two"),
          after: extensionsJson("three", "two")
        }
      ]);
      expect(await fs.readFile(local("settings.json"), "utf8")).to.equal(
        SETTINGS_ONLINE
      );
      expect(await fs.readFile(local("snippets/new.json"), "utf8")).to.equal(
        '{ "new": 1 }'
      );
      expect((await fs.stat(local("locale.json"))).mtime).to.eql(unchanged);
      expect(commands).to.eql([
        "uninstallExtension a.one",
        "installExtension a.three"
      ]);
      expect(section("Files Downloaded:")).to.eql([
        "  settings.json > settings.json",
        "  extensions.json > extensions.json",
        "  snippets|new.json > snippets|new.json"
      ]);
      expect(watching).to.equal(true);
    });

    it("should not change anything if the review is cancelled", async () => {
      selections = [cancel];
      await new Sync().download();
      expect(await fs.readFile(local("settings.json"), "utf8")).to.equal(
        SETTINGS
      );
      expect(await fs.pathExists(local("snippets"))).to.equal(false);
      expect(commands).to.eql([]);
      expect(summary).to.eql([]);
      expect(watching).to.equal(true);
    });

    it("should leave out extensions that stay as they are", async () => {
      extConfig.removeExtensions = false;
      customConfig.ignoreExtensions = ["three"];
      selections = [cancel];
      await new Sync().download();
      expect(lists[0]).to.not.include("extensions.json modified");
    });

    it("should not ask during an auto download", async () => {
      await new Sync().download("autoDownload");
      expect(await fs.readFile(local("settings.json"), "utf8")).to.equal(
        SETTINGS_ONLINE
      );
    });

    it("should not ask if there are no changes", async () => {
      await new Sync().download("autoDownload");
      vscodeStub.extensions.all = [];
      extConfig.syncExtensions = false;
      extConfig.forceDownload = true;
      summary = [];
      await new Sync().download();
      expect(section("Files Downloaded:")).to.eql(["  No files changed."]);
    });
  });
});
