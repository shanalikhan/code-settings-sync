import { expect } from "chai";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";

import { OsType } from "../../src/enums/osType.enum";
import { SyncMethod } from "../../src/enums/syncMethod.enum";
import { CustomConfig } from "../../src/models/customConfig.model";
import { ExtensionConfig } from "../../src/models/extensionConfig.model";
import { GitClient } from "../../src/service/git/gitClient";
import { GitRepositoryService } from "../../src/service/git/gitRepository.service";
import { state } from "../../src/state";
// eslint-disable-next-line import/order
import { vscodeStub } from "../setup";

const SETTINGS_CONTENT = '{"editor.fontSize": 15, "sync.test": true}';

interface IFakeMachine {
  service: GitRepositoryService;
  customConfig: CustomConfig;
  extConfig: ExtensionConfig;
  userFolder: string;
  storageFolder: string;
  savedExt: ExtensionConfig[];
  savedCustom: CustomConfig[];
  watcherStarted: number;
}

async function createBareRemote(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sync-remote-"));
  const remote = path.join(root, "remote.git");
  const git = new GitClient();
  const initResult = await git.tryRun(
    ["init", "--bare", "--initial-branch=master", remote],
    ""
  );
  if (initResult === null) {
    await git.run(["init", "--bare", remote], "");
    await git.run(["symbolic-ref", "HEAD", "refs/heads/master"], remote);
  }
  return remote;
}

function buildFakeEnvironment(userFolder: string): any {
  const separator = userFolder.endsWith("/") ? "" : "/";
  const user = userFolder + separator;
  return {
    OsType: OsType.Linux,
    USER_FOLDER: user,
    FILE_SETTING_NAME: "settings.json",
    FILE_KEYBINDING_NAME: "keybindings.json",
    FILE_KEYBINDING_MAC: "keybindingsMac.json",
    FILE_KEYBINDING_DEFAULT: "keybindings.json",
    FILE_EXTENSION_NAME: "extensions.json",
    FILE_EXTENSION: user + "extensions.json",
    FILE_CLOUDSETTINGS_NAME: "cloudSettings",
    FILE_CUSTOMIZEDSETTINGS_NAME: "syncLocalSettings.json",
    FILE_CUSTOMIZEDSETTINGS: user + "syncLocalSettings.json",
    FOLDER_SNIPPETS: user + "snippets",
    getVersion: () => "3.4.4"
  };
}

async function createMachine(
  repositoryUrl: string,
  branch: string
): Promise<IFakeMachine> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sync-machine-"));
  const userFolder = path.join(root, "User");
  const storageFolder = path.join(root, "storage");
  await fs.ensureDir(userFolder);
  await fs.ensureDir(storageFolder);
  await fs.writeFile(
    path.join(userFolder, "syncLocalSettings.json"),
    "{}",
    "utf8"
  );

  // The CustomConfig/CloudSettings constructors read the global state
  // singleton for the extension version.
  state.environment = buildFakeEnvironment(userFolder);

  const extConfig = new ExtensionConfig();
  extConfig.quietSync = true;
  extConfig.syncExtensions = false;
  extConfig.autoUpload = false;
  extConfig.autoDownload = false;
  extConfig.forceUpload = false;
  extConfig.forceDownload = false;
  extConfig.gist = null;

  const customConfig = new CustomConfig();
  customConfig.syncMethod = SyncMethod.GitRepository;
  customConfig.gitSettings.repositoryUrl = repositoryUrl;
  customConfig.gitSettings.branch = branch;
  customConfig.customFiles = {};

  const localConfig = {
    publicGist: false,
    userName: null,
    name: null,
    extConfig,
    customConfig
  };

  const savedExt: ExtensionConfig[] = [];
  const savedCustom: CustomConfig[] = [];
  let watcherStarted = 0;

  const fakeCommons: any = {
    ERROR_MESSAGE: "Sync: Test error",
    InitalizeSettings: async () => localConfig,
    GetCustomSettings: async () => customConfig,
    SaveSettings: async (setting: ExtensionConfig) => {
      savedExt.push(setting);
      return true;
    },
    SetCustomSettings: async (setting: CustomConfig) => {
      savedCustom.push(setting);
      return true;
    },
    ShowSummaryOutput: (..._args: unknown[]) => undefined,
    AskGistDescription: async () => "test gist description",
    webviewService: {
      OpenLandingPage: (_cmd?: string) => undefined
    }
  };

  const fakeWatcher: any = {
    HandleStopWatching: async () => undefined,
    HandleStartWatching: async () => {
      watcherStarted += 1;
    }
  };

  const fakeState: any = {
    instanceID: "test",
    environment: buildFakeEnvironment(userFolder),
    commons: fakeCommons,
    watcher: fakeWatcher,
    context: {
      globalStoragePath: storageFolder,
      extensionPath: process.cwd(),
      globalState: {
        get: (_key: string) => undefined,
        update: async (_key: string, _value: unknown) => undefined
      }
    }
  };

  return {
    service: new GitRepositoryService(fakeState),
    customConfig,
    extConfig,
    userFolder,
    storageFolder,
    savedExt,
    savedCustom,
    get watcherStarted() {
      return watcherStarted;
    }
  } as IFakeMachine;
}

describe("GitRepositoryService", function () {
  this.timeout(60000);

  let promptAnswers: string[];
  let originalShowInformation: (...args: unknown[]) => Promise<unknown>;

  before(() => {
    promptAnswers = [];
    originalShowInformation = vscodeStub.window.showInformationMessage;
    // Accept every confirmation prompt ("Yes") and record it.
    (vscodeStub.window as any).showInformationMessage = async (
      ...args: unknown[]
    ) => {
      promptAnswers.push(String(args[0]));
      return "Yes";
    };
  });

  after(() => {
    vscodeStub.window.showInformationMessage = originalShowInformation;
  });

  async function remoteHeadFiles(
    remote: string,
    revision = "HEAD"
  ): Promise<string[]> {
    const git = new GitClient();
    const output = await git.run(["ls-tree", "-r", "--name-only", revision], remote);
    return output
      .split("\n")
      .map(line => line.trim())
      .filter(line => line !== "");
  }

  async function remoteCommitCount(
    remote: string,
    revision = "HEAD"
  ): Promise<number> {
    const git = new GitClient();
    const count = await git.run(["rev-list", "--count", revision], remote);
    return parseInt(count.trim(), 10);
  }

  it("should upload the settings to the repository", async () => {
    const remote = await createBareRemote();
    const machine = await createMachine(remote, "");
    await fs.writeFile(
      path.join(machine.userFolder, "settings.json"),
      SETTINGS_CONTENT,
      "utf8"
    );

    await machine.service.Export();

    // The remote now carries the settings plus the manifest.
    const files = await remoteHeadFiles(remote);
    expect(files).to.include("settings.json");
    expect(files).to.include("cloudSettings");

    const git = new GitClient();
    const pushed = await git.readRemoteFile(
      machine.storageFolder + "/git-repository",
      "HEAD",
      "settings.json"
    );
    expect(pushed).to.equals(SETTINGS_CONTENT);

    const manifestRaw = await git.readRemoteFile(
      machine.storageFolder + "/git-repository",
      "HEAD",
      "cloudSettings"
    );
    const manifest = JSON.parse(manifestRaw);
    expect(manifest.files).to.include("settings.json");
    expect(manifest.lastUpload).to.not.equals(null);

    // Timestamps recorded and settings saved.
    expect(machine.customConfig.gitSettings.lastUpload).to.not.equals(null);
    expect(machine.savedCustom.length).to.equals(1);
  });

  it("sorts uploaded JSON in memory without modifying user files", async () => {
    const remote = await createBareRemote();
    const machine = await createMachine(remote, "");
    machine.extConfig.sortAlphabetically = true;
    const settings = path.join(machine.userFolder, "settings.json");
    const content = '{"z":false,"a":true}';
    await fs.writeFile(settings, content);
    await machine.service.Export();
    const uploaded = await new GitClient().run(["show", "HEAD:settings.json"], remote);
    expect(Object.keys(JSON.parse(uploaded))).to.deep.equal(["a", "z"]);
    expect(await fs.readFile(settings, "utf8")).to.equal(content);
  });

  it("should skip the upload when nothing changed", async () => {
    const remote = await createBareRemote();
    const machine = await createMachine(remote, "");
    await fs.writeFile(
      path.join(machine.userFolder, "settings.json"),
      SETTINGS_CONTENT,
      "utf8"
    );

    await machine.service.Export();
    const commitsAfterFirst = await remoteCommitCount(remote);
    const savedAfterFirst = machine.savedCustom.length;

    // A second upload on the same machine changes nothing.
    await machine.service.Export();

    expect(await remoteCommitCount(remote)).to.equals(commitsAfterFirst);
    expect(machine.savedCustom.length).to.equals(savedAfterFirst);
  });

  it("should upload modified settings and remove deleted ones", async () => {
    const remote = await createBareRemote();
    const machine = await createMachine(remote, "");
    const workDir = path.join(machine.storageFolder, "git-repository");

    await fs.writeFile(
      path.join(machine.userFolder, "settings.json"),
      '{"first": true}',
      "utf8"
    );
    await fs.writeFile(
      path.join(machine.userFolder, "extra.json"),
      '{"extra": true}',
      "utf8"
    );
    await machine.service.Export();

    expect(await remoteHeadFiles(remote)).to.include("extra.json");

    // Modify settings and delete the extra file locally.
    await fs.writeFile(
      path.join(machine.userFolder, "settings.json"),
      '{"first": true, "second": true}',
      "utf8"
    );
    await fs.remove(path.join(machine.userFolder, "extra.json"));
    await machine.service.Export();

    const files = await remoteHeadFiles(remote);
    expect(files).to.include("settings.json");
    expect(files).to.not.include("extra.json");

    const git = new GitClient();
    const pushed = await git.readRemoteFile(workDir, "HEAD", "settings.json");
    expect(pushed).to.equals('{"first": true, "second": true}');
  });

  it("should download the settings on another machine", async () => {
    const remote = await createBareRemote();
    const sender = await createMachine(remote, "");
    await fs.writeFile(
      path.join(sender.userFolder, "settings.json"),
      SETTINGS_CONTENT,
      "utf8"
    );
    await sender.service.Export();

    const receiver = await createMachine(remote, "");
    await receiver.service.Import();

    const downloaded = await fs.readFile(
      path.join(receiver.userFolder, "settings.json"),
      "utf8"
    );
    expect(downloaded).to.equals(SETTINGS_CONTENT);
    expect(receiver.customConfig.gitSettings.lastDownload).to.not.equals(null);
    expect(receiver.savedCustom.length).to.equals(1);
  });

  it("should report up-to-date on a repeated download", async () => {
    const remote = await createBareRemote();
    const sender = await createMachine(remote, "");
    await fs.writeFile(
      path.join(sender.userFolder, "settings.json"),
      SETTINGS_CONTENT,
      "utf8"
    );
    await sender.service.Export();

    const receiver = await createMachine(remote, "");
    await receiver.service.Import();
    const savedAfterFirst = receiver.savedCustom.length;

    receiver.extConfig.autoUpload = true;
    const before = receiver.watcherStarted;
    // Nothing changed remotely: the second download bails out early.
    await receiver.service.Import();
    expect(receiver.savedCustom.length).to.equals(savedAfterFirst);
    expect(receiver.watcherStarted).to.equal(before + 1);
  });

  it("should sync through a named branch profile", async () => {
    const remote = await createBareRemote();
    const office = await createMachine(remote, "office");
    await fs.writeFile(
      path.join(office.userFolder, "settings.json"),
      '{"office": true}',
      "utf8"
    );
    await office.service.Export();

    // The office branch exists on the remote and carries the file.
    const git = new GitClient();
    const branches = await git.run(["branch", "--list", "office"], remote);
    expect(branches).to.contain("office");
    const files = await remoteHeadFiles(remote, "office");
    expect(files).to.include("settings.json");

    // Another machine downloads from the office profile.
    const laptop = await createMachine(remote, "office");
    await laptop.service.Import();
    const downloaded = await fs.readFile(
      path.join(laptop.userFolder, "settings.json"),
      "utf8"
    );
    expect(downloaded).to.equals('{"office": true}');
  });

  it("leaves local settings alone after a fetch failure", async () => {
    const remote = await createBareRemote();
    const machine = await createMachine(remote, "");
    const settings = path.join(machine.userFolder, "settings.json");
    await fs.writeFile(settings, SETTINGS_CONTENT);
    await machine.service.Export();
    await fs.writeFile(settings, "{}");
    machine.extConfig.forceDownload = true;
    await fs.rename(remote, remote + "-offline");
    await machine.service.Import();
    expect(await fs.readFile(settings, "utf8")).to.equal("{}");
  });

  it("does not reuse a different remote's working copy", async () => {
    const remote = await createBareRemote();
    const machine = await createMachine(remote, "");
    await fs.writeFile(path.join(machine.userFolder, "settings.json"), SETTINGS_CONTENT);
    await machine.service.Export();
    const other = await createBareRemote();
    machine.customConfig.gitSettings.repositoryUrl = other;
    machine.extConfig.forceUpload = true;
    await machine.service.Export();
    expect(await new GitClient().run(["branch", "--list"], other)).to.equal("");
  });

  it("refuses an out-of-tree deletion in a remote manifest", async () => {
    const remote = await createBareRemote();
    const machine = await createMachine(remote, "");
    const work = path.join(machine.storageFolder, "git-repository");
    const keep = path.join(machine.storageFolder, "keep.json");
    await fs.writeFile(keep, "keep");
    await machine.service.Export();
    const git = new GitClient();
    await fs.writeFile(path.join(work, "cloudSettings"), JSON.stringify({files:["../keep.json"]}));
    await git.addPaths(work, ["cloudSettings"]);
    await git.commit(work, "invalid manifest");
    await git.push(work, "master");
    await machine.service.Export();
    expect(await fs.readFile(keep, "utf8")).to.equal("keep");
  });

  it("should ask for the url when none is configured", async () => {
    const machine = await createMachine("", "");
    // ResolveRepositoryUrl asks the user; the stub answers undefined.
    await machine.service.Export();
    expect(machine.savedCustom.length).to.equals(0);
    expect(
      promptAnswers.some(message => message.indexOf("Git Repository URL") > -1)
    ).to.equals(true);
  });
});
