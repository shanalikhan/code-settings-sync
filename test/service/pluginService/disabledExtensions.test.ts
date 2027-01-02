import { vscodeStub } from "../../vscodeStub";

import { expect } from "chai";
import * as fs from "fs-extra";
import { createServer, Server } from "http";
import { AddressInfo } from "net";
import { tmpdir } from "os";
import { join } from "path";

import { CustomConfig } from "../../../src/models/customConfig.model";
import { ExtensionConfig } from "../../../src/models/extensionConfig.model";
import {
  ExtensionInformation,
  PluginService
} from "../../../src/service/plugin.service";
import { state } from "../../../src/state";
import { Sync } from "../../../src/sync";

interface IExtension {
  id: string;
  disabled?: boolean;
  disabledInWorkspace?: boolean;
  extensionPack?: string[];
  notInMarketplace?: boolean;
}

/**
 * The files VS Code stores on disk and the commands it has for extensions.
 */
class Machine {
  public readonly commands: string[] = [];
  public failAfterDisableAll = false;
  private readonly root = fs.mkdtempSync(join(tmpdir(), "settings-sync-"));
  private readonly userFolder = join(this.root, "User");
  private readonly extensionFolder = join(this.root, "extensions");

  constructor(private extensions: IExtension[]) {
    fs.mkdirpSync(join(this.userFolder, "globalStorage"));
    fs.mkdirpSync(this.extensionFolder);
    this.save();
    this.use();
  }

  /** Makes this the machine the code under test is running on. */
  public use() {
    state.environment = {
      USER_FOLDER: this.userFolder,
      EXTENSION_FOLDER: this.extensionFolder,
      FILE_CUSTOMIZEDSETTINGS: join(this.userFolder, "syncLocalSettings.json"),
      FILE_EXTENSION_NAME: "extensions.json",
      FILE_CLOUDSETTINGS_NAME: "cloudSettings"
    } as any;
    vscodeStub.commands.executeCommand = async (command, id) => {
      this.commands.push(command.split(".").pop());
      this.execute(command, id);
      this.save();
    };
    this.save();
  }

  public addProfile() {
    fs.writeJsonSync(join(this.userFolder, "globalStorage", "storage.json"), {
      userDataProfiles: [{ location: "1", name: "Work" }]
    });
  }

  public get disabled(): string[] {
    return this.extensions.filter(ext => ext.disabled).map(ext => ext.id);
  }

  public get installed(): string[] {
    return this.extensions.map(ext => ext.id);
  }

  public remove() {
    fs.removeSync(this.root);
  }

  private execute(command: string, id: string) {
    switch (command) {
      case "workbench.extensions.action.disableAll":
        this.extensions.forEach(ext => (ext.disabled = true));
        break;
      case "workbench.extensions.action.enableAll":
        this.extensions.forEach(ext => (ext.disabled = false));
        break;
      case "workbench.extensions.uninstallExtension":
        this.extensions = this.extensions.filter(
          ext => ext.id !== id.toLowerCase()
        );
        break;
      case "workbench.extensions.installExtension":
        const extension = this.extensions.find(
          ext => ext.id === id.toLowerCase()
        );
        if (!extension) {
          this.extensions.push({ id: id.toLowerCase() });
          break;
        }
        if (
          extension.notInMarketplace ||
          (this.failAfterDisableAll && this.commands.includes("disableAll"))
        ) {
          throw new Error(`The extension '${id}' was not found.`);
        }
        if (extension.disabled) {
          extension.disabled = false;
          (extension.extensionPack || []).forEach(member =>
            this.execute(command, member)
          );
        }
        break;
      default:
        throw new Error(`Unknown command ${command}`);
    }
  }

  private save() {
    const manifests = this.extensions.map(ext => {
      const [publisher, name] = ext.id.split(".");
      const { extensionPack } = ext;
      return { name, publisher, version: "1.0.0", extensionPack };
    });
    manifests.forEach((manifest, index) =>
      fs.outputJsonSync(
        join(this.extensionFolder, this.extensions[index].id, "package.json"),
        manifest
      )
    );
    fs.writeJsonSync(
      join(this.extensionFolder, "extensions.json"),
      this.extensions.map(({ id }) => ({
        identifier: { id },
        relativeLocation: id
      }))
    );

    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(
      join(this.userFolder, "globalStorage", "state.vscdb")
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)"
    );
    db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run(
      "extensionsIdentifiers/disabled",
      JSON.stringify(this.disabled.map(id => ({ id })))
    );
    db.close();

    vscodeStub.extensions.all = this.extensions
      .map((ext, index) => ({ ...ext, packageJSON: manifests[index] }))
      .filter(ext => !ext.disabled && !ext.disabledInWorkspace);
  }
}

function toJson(extensions: { [id: string]: boolean | undefined }): string {
  return JSON.stringify(
    Object.keys(extensions).map(id => {
      const [publisher, name] = id.split(".");
      const disabled = extensions[id];
      return { metadata: {}, name, publisher, version: "1.0.0", disabled };
    })
  );
}

describe("Disabled extensions", function() {
  const machines: Machine[] = [];
  const createMachine = (...extensions: IExtension[]) => {
    const machine = new Machine(extensions);
    machines.push(machine);
    return machine;
  };

  this.beforeAll(function() {
    try {
      require("node:sqlite");
    } catch (err) {
      this.skip();
    }
  });

  this.afterEach(() => {
    machines.splice(0).forEach(machine => machine.remove());
  });

  describe("CreateExtensionList", () => {
    const states = (list: ExtensionInformation[]) =>
      list.map(ext => [ext.name, ext.disabled]);

    it("should list disabled extensions", async () => {
      createMachine(
        { id: "a.enabled" },
        { id: "a.disabled", disabled: true },
        { id: "a.workspace", disabledInWorkspace: true }
      );
      expect(states(await PluginService.CreateExtensionList(true))).to.eql([
        ["enabled", false],
        ["disabled", true],
        ["workspace", false]
      ]);
    });

    it("should leave out the state if it is not synced", async () => {
      createMachine({ id: "a.enabled" }, { id: "a.disabled", disabled: true });
      expect(states(await PluginService.CreateExtensionList(false))).to.eql([
        ["enabled", undefined],
        ["disabled", undefined]
      ]);
    });

    it("should only list running extensions if there are profiles", async () => {
      createMachine(
        { id: "a.enabled" },
        { id: "a.disabled", disabled: true }
      ).addProfile();
      expect(states(await PluginService.CreateExtensionList(true))).to.eql([
        ["enabled", undefined]
      ]);
    });
  });

  describe("GetDeletedExtensions", () => {
    const getDeleted = async (json: string) =>
      (
        await PluginService.GetDeletedExtensions(
          ExtensionInformation.fromJSONList(json),
          []
        )
      ).map(ext => ext.name);

    it("should keep disabled extensions an older version did not upload", async () => {
      createMachine(
        { id: "a.kept" },
        { id: "a.removed" },
        { id: "a.disabled", disabled: true }
      );
      expect(await getDeleted(toJson({ "a.kept": undefined }))).to.eql([
        "removed"
      ]);
    });

    it("should remove disabled extensions that were uninstalled", async () => {
      createMachine({ id: "a.kept" }, { id: "a.disabled", disabled: true });
      expect(await getDeleted(toJson({ "a.kept": false }))).to.eql([
        "disabled"
      ]);
    });
  });

  describe("SyncDisabledState", () => {
    it("should enable and disable extensions", async () => {
      const machine = createMachine(
        { id: "a.disable" },
        { id: "a.enable", disabled: true },
        { id: "a.same" },
        { id: "a.ignored" },
        { id: "a.local", disabled: true }
      );
      const result = await PluginService.SyncDisabledState(
        toJson({
          "A.Disable": true,
          "A.Enable": false,
          "a.same": false,
          "a.ignored": true,
          "a.missing": true
        }),
        ["ignored"]
      );
      expect(machine.disabled).to.eql(["a.disable", "a.local"]);
      expect(result).to.eql({
        changed: { enable: ["a.enable"], disable: ["a.disable"] },
        failed: []
      });
    });

    it("should not do anything if the state is the same or unknown", async () => {
      const machine = createMachine(
        { id: "a.enabled" },
        { id: "a.disabled", disabled: true },
        { id: "a.unknown", disabled: true }
      );
      await PluginService.SyncDisabledState(
        toJson({
          "a.enabled": false,
          "a.disabled": true,
          "a.unknown": undefined
        }),
        []
      );
      expect(machine.commands).to.eql([]);
    });

    it("should not disable a member of an enabled extension pack", async () => {
      const machine = createMachine(
        { id: "a.pack", extensionPack: ["A.Member"] },
        { id: "a.member" },
        { id: "a.other" }
      );
      const result = await PluginService.SyncDisabledState(
        toJson({ "a.pack": false, "a.member": true, "a.other": true }),
        []
      );
      expect(machine.disabled).to.eql(["a.other"]);
      expect(result.failed).to.eql(["a.member"]);
    });

    it("should not enable a disabled member of an extension pack", async () => {
      const machine = createMachine(
        { id: "a.pack", extensionPack: ["a.member"] },
        { id: "a.member", disabled: true },
        { id: "a.other" }
      );
      const result = await PluginService.SyncDisabledState(
        toJson({ "a.pack": false, "a.member": true, "a.other": true }),
        []
      );
      expect(machine.disabled).to.eql(["a.member"]);
      expect(result.failed).to.eql(["a.other"]);
    });

    it("should not disable anything if an extension could not be enabled again", async () => {
      const machine = createMachine(
        { id: "a.vsix", notInMarketplace: true },
        { id: "a.other" }
      );
      const result = await PluginService.SyncDisabledState(
        toJson({ "a.vsix": false, "a.other": true }),
        []
      );
      expect(machine.commands).to.not.include("disableAll");
      expect(result.failed).to.eql(["a.other"]);
    });

    it("should not leave everything disabled if enabling fails", async () => {
      const machine = createMachine({ id: "a.enabled" }, { id: "a.other" });
      machine.failAfterDisableAll = true;
      let error: Error = null;
      try {
        await PluginService.SyncDisabledState(
          toJson({ "a.enabled": false, "a.other": true }),
          []
        );
      } catch (err) {
        error = err;
      }
      expect(error).to.be.an("error");
      expect(machine.disabled).to.eql([]);
    });
  });

  describe("upload and download", function() {
    this.timeout(20000);

    const gist = {
      id: "gist",
      public: false,
      owner: { login: "user" },
      files: {} as { [name: string]: { content: string } }
    };
    let server: Server;
    let customConfig: CustomConfig;

    before(done => {
      server = createServer((req, res) => {
        let body = "";
        req.on("data", chunk => (body += chunk));
        req.on("end", () => {
          if (req.method === "PATCH") {
            gist.files = JSON.parse(body).files;
          }
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(req.url === "/user" ? gist.owner : gist));
        });
      }).listen(0, "127.0.0.1", done);
    });

    after(done => {
      server.close(done);
    });

    beforeEach(() => {
      gist.files = {};
      const { port } = server.address() as AddressInfo;
      customConfig = new CustomConfig();
      customConfig.token = "token";
      customConfig.githubEnterpriseUrl = `http://127.0.0.1:${port}`;
      customConfig.lastDownload = new Date();
      const extConfig = new ExtensionConfig();
      extConfig.gist = gist.id;
      extConfig.quietSync = true;
      extConfig.forceDownload = true;
      state.commons = {
        InitalizeSettings: async () => ({ customConfig, extConfig }),
        HandleStopWatching: async () => undefined,
        SaveSettings: async () => true,
        SetCustomSettings: async (config: CustomConfig) => {
          await fs.writeJson(state.environment.FILE_CUSTOMIZEDSETTINGS, config);
          return true;
        }
      } as any;
    });

    const transfer = async (from: Machine, to: Machine) => {
      from.use();
      await state.commons.SetCustomSettings(customConfig);
      await new Sync().upload();
      to.use();
      await new Sync().download();
    };

    it("should install, remove, enable and disable extensions", async () => {
      const from = createMachine(
        { id: "a.one" },
        { id: "a.two", disabled: true },
        { id: "a.three", disabled: true }
      );
      const to = createMachine(
        { id: "a.one", disabled: true },
        { id: "a.two" },
        { id: "a.four", disabled: true }
      );
      await transfer(from, to);
      expect(to.installed).to.have.members(["a.one", "a.two", "a.three"]);
      expect(to.disabled).to.have.members(["a.two", "a.three"]);
    });

    it("should only install and remove extensions if syncDisabledExtensions is off", async () => {
      customConfig.syncDisabledExtensions = false;
      const from = createMachine(
        { id: "a.one" },
        { id: "a.two", disabled: true }
      );
      const to = createMachine(
        { id: "a.one", disabled: true },
        { id: "a.three" }
      );
      await transfer(from, to);
      expect(to.installed).to.have.members(["a.one", "a.two"]);
      expect(to.disabled).to.eql(["a.one"]);
    });
  });
});
