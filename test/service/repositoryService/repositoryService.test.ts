import { vscodeStub } from "../../vscodeStub";

import { expect } from "chai";
import { execFileSync, spawn } from "child_process";
import * as fs from "fs-extra";
import { createServer, Server } from "http";
import { AddressInfo } from "net";
import { tmpdir } from "os";
import { join } from "path";

import Commons from "../../../src/commons";
import { OsType, SyncMethod } from "../../../src/enums";
import { CustomConfig } from "../../../src/models/customConfig.model";
import { ExtensionConfig } from "../../../src/models/extensionConfig.model";
import {
  RepositoryHost,
  RepositorySetupService
} from "../../../src/service/repositorySetup.service";
import { state } from "../../../src/state";
import { Sync } from "../../../src/sync";

const SETTINGS = '{\r\n  "window.title": "Größe"\r\n}\r\n';

describe("Git repository", function() {
  this.timeout(120000);

  const { GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM } = process.env;
  const originalWindow = { ...vscodeStub.window };
  const originalLogException = Commons.LogException;
  const window: any = vscodeStub.window;
  let root: string;
  let remote: string;
  let errors: string[];
  let prompts: string[];
  let answer: string;

  const git = (...args: string[]) =>
    execFileSync("git", ["--git-dir", remote, ...args]).toString();
  const show = (branch: string, path: string) =>
    git("show", `${branch}:${path}`);
  const listFiles = (branch: string) =>
    git("ls-tree", "-r", "--name-only", branch)
      .trim()
      .split("\n");
  const countCommits = (branch: string) =>
    Number(git("rev-list", "--count", branch));

  /** Commits a file that does not come from Settings Sync. */
  const commitFile = (branch: string, path: string, content: string) => {
    const clone = fs.mkdtempSync(join(root, "clone-"));
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", clone, ...args], { stdio: "pipe" });
    run("init", "--quiet");
    try {
      run("pull", "--quiet", remote, branch);
    } catch (err) {
      // The branch is new.
    }
    fs.outputFileSync(join(clone, path), content);
    run("add", ".");
    const user = ["-c", "user.name=Test", "-c", "user.email=test@localhost"];
    run(...user, "commit", "--quiet", "-m", "Change");
    run("push", "--quiet", remote, `HEAD:refs/heads/${branch}`);
  };

  class Machine {
    public readonly config = new CustomConfig();
    public readonly extConfig = new ExtensionConfig();
    public watching = 0;
    private readonly folder = join(fs.mkdtempSync(join(root, "pc-")), "User");

    constructor(private os = OsType.Linux) {
      fs.mkdirpSync(this.folder);
      this.extConfig.gist = "";
      this.extConfig.quietSync = true;
      this.config.syncMethod = SyncMethod.Repository;
      this.config.repositoryUrl = remote;
    }

    public write(name: string, content: string) {
      fs.outputFileSync(join(this.folder, name), content);
    }

    public read(name: string): string {
      return fs.readFileSync(join(this.folder, name), "utf8");
    }

    public remove(name: string) {
      fs.removeSync(join(this.folder, name));
    }

    public upload(): Promise<void> {
      this.use();
      return new Sync().upload();
    }

    public download(): Promise<void> {
      this.use();
      return new Sync().download();
    }

    public use() {
      const file = join(this.folder, "syncLocalSettings.json");
      fs.writeJsonSync(file, this.config);
      state.environment = {
        OsType: this.os,
        USER_FOLDER: join(this.folder, "/"),
        FILE_CUSTOMIZEDSETTINGS: file,
        FILE_CLOUDSETTINGS_NAME: "cloudSettings",
        FILE_EXTENSION_NAME: "extensions.json",
        FILE_SETTING_NAME: "settings.json",
        FILE_KEYBINDING_NAME: "keybindings.json",
        FILE_KEYBINDING_DEFAULT: "keybindings.json",
        FILE_KEYBINDING_MAC: "keybindingsMac.json"
      } as any;
      state.commons = {
        ERROR_MESSAGE: "error",
        webviewService: { UpdateSettingsPage: () => undefined },
        InitalizeSettings: async () => ({
          customConfig: this.config,
          extConfig: this.extConfig
        }),
        GetSettings: () => this.extConfig,
        GetCustomSettings: async () => this.config,
        HandleStartWatching: async () => this.watching++,
        HandleStopWatching: async () => undefined,
        SaveSettings: async () => true,
        SetCustomSettings: async () => true
      } as any;
    }
  }

  before(() => {
    root = fs.mkdtempSync(join(tmpdir(), "settings-sync-test-"));
    const config = join(root, "gitconfig");
    fs.writeFileSync(config, "");
    Object.assign(process.env, {
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: "1"
    });
  });

  beforeEach(() => {
    remote = fs.mkdtempSync(join(root, "remote-"));
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    git("symbolic-ref", "HEAD", "refs/heads/master");

    errors = [];
    prompts = [];
    answer = undefined;
    Commons.LogException = (_, message) => errors.push(message);
    window.showInformationMessage = async (message: string) => {
      prompts.push(message);
      return answer;
    };
  });

  afterEach(() => {
    Object.assign(vscodeStub.window, originalWindow);
    Commons.LogException = originalLogException;
  });

  after(() => {
    const originalEnv = { GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM };
    for (const name of Object.keys(originalEnv)) {
      delete process.env[name];
      if (originalEnv[name] !== undefined) {
        process.env[name] = originalEnv[name];
      }
    }
    fs.removeSync(root);
  });

  it("should transfer settings, snippets and custom files", async () => {
    const from = new Machine();
    from.write("settings.json", SETTINGS);
    from.write("snippets/c.json", '{ "c": 1 }');
    from.write("snippets/ä b.json", "{}");
    from.config.customFiles = { ".eslintrc": join(root, "from.eslintrc") };
    fs.writeFileSync(join(root, "from.eslintrc"), "custom");
    await from.upload();

    expect(errors).to.eql([]);
    expect(
      git("-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "HEAD")
        .trim()
        .split("\n")
    ).to.eql([
      "vscode/CustomFiles/.eslintrc",
      "vscode/User/extensions.json",
      "vscode/User/settings.json",
      "vscode/User/snippets/c.json",
      "vscode/User/snippets/ä b.json"
    ]);

    const to = new Machine();
    to.write("settings.json", "{}");
    to.config.customFiles = { ".eslintrc": join(root, "to", ".eslintrc") };
    await to.download();

    expect(errors).to.eql([]);
    expect(to.read("settings.json")).to.equal(SETTINGS);
    expect(to.read("snippets/c.json")).to.equal('{ "c": 1 }');
    expect(to.read("snippets/ä b.json")).to.equal("{}");
    expect(fs.readFileSync(join(root, "to", ".eslintrc"), "utf8")).to.equal(
      "custom"
    );
  });

  it("should add commits, and only for changes", async () => {
    const machine = new Machine();
    machine.extConfig.autoUpload = true;
    machine.write("settings.json", '{ "a": 1 }');
    machine.write("snippets/c.json", "{}");
    await machine.upload();
    await machine.upload();
    expect(countCommits("master")).to.equal(1);

    machine.remove("snippets/c.json");
    await machine.upload();
    expect(countCommits("master")).to.equal(2);
    expect(listFiles("master")).to.not.include("vscode/User/snippets/c.json");
    expect(show("master~1", "vscode/User/snippets/c.json")).to.equal("{}");

    expect(machine.watching).to.equal(3);
    expect(prompts).to.eql([]);
    expect(errors).to.eql([]);
  });

  it("should restore settings that were reverted in the repository", async () => {
    const machine = new Machine();
    machine.write("settings.json", '{ "a": 1 }');
    await machine.upload();
    machine.write("settings.json", '{ "a": 2 }');
    await machine.upload();

    commitFile("master", "vscode/User/settings.json", '{ "a": 1 }');
    await machine.download();
    expect(machine.read("settings.json")).to.equal('{ "a": 1 }');
  });

  it("should leave other files in the repository alone", async () => {
    commitFile("master", "README.md", "readme");
    commitFile("master", "package.json", "{}");
    const machine = new Machine();
    machine.write("settings.json", "{}");
    await machine.upload();

    expect(prompts).to.eql([]);
    expect(listFiles("master")).to.include.members([
      "README.md",
      "package.json",
      "vscode/User/settings.json"
    ]);
    machine.config.repositoryCommit = null;
    await machine.download();
    expect(() => machine.read("package.json")).to.throw();
  });

  it("should keep the keybindings of other operating systems", async () => {
    const mac = new Machine(OsType.Mac);
    mac.write("keybindings.json", '[{ "key": "cmd+a" }]');
    await mac.upload();

    const linux = new Machine();
    await linux.download();
    linux.write("keybindings.json", '[{ "key": "ctrl+a" }]');
    await linux.upload();

    expect(show("master", "vscode/User/keybindingsMac.json")).to.contain("cmd");
    expect(show("master", "vscode/User/keybindings.json")).to.contain("ctrl");
    await mac.download();
    expect(mac.read("keybindings.json")).to.contain("cmd");
    expect(errors).to.eql([]);
  });

  it("should keep branches separate", async () => {
    const machine = new Machine();
    machine.write("settings.json", '{ "at": "home" }');
    await machine.upload();

    machine.config.repositoryBranch = "office";
    machine.write("settings.json", '{ "at": "office" }');
    await machine.upload();
    expect(git("merge-base", "master", "office")).to.equal(
      git("rev-parse", "master")
    );

    machine.config.repositoryBranch = "master";
    await machine.download();
    expect(machine.read("settings.json")).to.equal('{ "at": "home" }');
    machine.config.repositoryBranch = "office";
    await machine.download();
    expect(machine.read("settings.json")).to.equal('{ "at": "office" }');
    expect(prompts).to.eql([]);
    expect(errors).to.eql([]);
  });

  it("should ask before replacing settings that were not downloaded", async () => {
    const first = new Machine();
    first.write("settings.json", '{ "a": 1 }');
    await first.upload();

    const second = new Machine();
    second.write("settings.json", '{ "a": 2 }');
    answer = "No";
    await second.upload();
    expect(prompts.length).to.equal(1);
    expect(countCommits("master")).to.equal(1);

    answer = "Yes";
    await second.upload();
    expect(prompts.length).to.equal(2);
    expect(show("master", "vscode/User/settings.json")).to.contain("2");

    first.write("settings.json", '{ "a": 3 }');
    first.extConfig.forceUpload = true;
    await first.upload();
    expect(prompts.length).to.equal(2);
    expect(show("master", "vscode/User/settings.json")).to.contain("3");
  });

  it("should not overwrite a commit that is pushed during the upload", async () => {
    const machine = new Machine();
    commitFile("master", "vscode/User/settings.json", '{ "a": 1 }');
    machine.write("settings.json", '{ "a": 2 }');
    window.showInformationMessage = async () => {
      commitFile("master", "vscode/User/settings.json", '{ "a": 3 }');
      return "Yes";
    };
    await machine.upload();
    expect(errors.length).to.equal(1);
    expect(show("master", "vscode/User/settings.json")).to.contain("3");
    expect(machine.config.repositoryCommit).to.equal(null);
  });

  it("should only download new commits unless it is forced", async () => {
    const machine = new Machine();
    machine.write("settings.json", '{ "a": 1 }');
    await machine.upload();
    machine.write("settings.json", '{ "a": 2 }');
    await machine.download();
    expect(machine.read("settings.json")).to.equal('{ "a": 2 }');

    machine.extConfig.forceDownload = true;
    await machine.download();
    expect(machine.read("settings.json")).to.equal('{ "a": 1 }');
  });

  it("should report a missing branch and an invalid one", async () => {
    const machine = new Machine();
    await machine.download();
    expect(errors.pop()).to.contain("master does not exist");
    machine.config.repositoryBranch = "a:b";
    await machine.upload();
    expect(errors.pop()).to.contain("not a valid branch name");
  });

  it("should refuse a password in the URL", async () => {
    const machine = new Machine();
    machine.config.repositoryUrl = "https://user:secret@localhost/a.git";
    await machine.upload();
    expect(errors.length).to.equal(1);
    expect(errors[0]).to.not.contain("secret");
  });

  describe("server", () => {
    let server: Server;
    let url: string;
    let created: any;
    let gist: any;

    before(done => {
      server = createServer((req, res) => {
        if (req.url.startsWith("/api/")) {
          let body = "";
          req.on("data", chunk => (body += chunk));
          req.on("end", () => {
            created = { url: req.url, body: JSON.parse(body), ...req.headers };
            const clone = `${url}/repository.git`;
            res.statusCode = created.body.name === "exists" ? 422 : 201;
            res.end(
              JSON.stringify({ clone_url: clone, http_url_to_repo: clone })
            );
          });
          return;
        }

        if (req.url === "/user" || req.url.startsWith("/gists")) {
          let body = "";
          req.on("data", chunk => (body += chunk));
          req.on("end", () => {
            if (body) {
              const { files } = JSON.parse(body);
              gist = { id: "gist", owner: { login: "user" }, files };
            }
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(req.url === "/user" ? gist.owner : gist));
          });
          return;
        }

        const credentials = Buffer.from("x-access-token:secret-token");
        const expected = `Basic ${credentials.toString("base64")}`;
        if (req.headers.authorization !== expected) {
          res.writeHead(401, { "WWW-Authenticate": "Basic" }).end();
          return;
        }
        const [path, query] = req.url.split("?");
        const backend = spawn("git", ["http-backend"], {
          env: {
            ...process.env,
            GIT_PROJECT_ROOT: remote,
            GIT_HTTP_EXPORT_ALL: "1",
            PATH_INFO: path.replace("/repository.git", ""),
            QUERY_STRING: query || "",
            REQUEST_METHOD: req.method,
            REMOTE_USER: "user",
            CONTENT_TYPE: req.headers["content-type"] || "",
            HTTP_CONTENT_ENCODING: req.headers["content-encoding"] || ""
          } as any
        });
        req.pipe(backend.stdin);
        const output: Buffer[] = [];
        backend.stdout.on("data", chunk => output.push(chunk));
        backend.on("close", () => {
          const response = Buffer.concat(output);
          const end = response.indexOf("\r\n\r\n");
          for (const line of response.toString("utf8", 0, end).split("\r\n")) {
            const [name, value] = line.split(": ");
            if (name === "Status") {
              res.statusCode = parseInt(value, 10);
            } else {
              res.setHeader(name, value);
            }
          }
          res.end(response.slice(end + 4));
        });
      }).listen(0, "127.0.0.1", () => {
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        done();
      });
    });

    after(done => {
      server.close(done);
    });

    it("should use the token", async () => {
      const machine = new Machine();
      machine.config.repositoryUrl = `${url}/repository.git`;
      machine.config.repositoryToken = "secret-token";
      machine.write("settings.json", '{ "a": 1 }');
      await machine.upload();
      expect(errors).to.eql([]);

      const other = new Machine();
      Object.assign(other.config, machine.config, { repositoryCommit: null });
      await other.download();
      expect(errors).to.eql([]);
      expect(other.read("settings.json")).to.equal('{ "a": 1 }');
    });

    it("should report a wrong token without showing it", async () => {
      const machine = new Machine();
      machine.config.repositoryUrl = `${url}/repository.git`;
      machine.config.repositoryToken = "wrong-token";
      await machine.upload();
      expect(errors.length).to.equal(1);
      expect(errors[0]).to.contain("Check the repository token");
      expect(errors[0]).to.not.contain("wrong-token");
      expect(errors[0]).to.not.contain(
        Buffer.from("x-access-token:wrong-token").toString("base64")
      );
    });

    [
      {
        host: RepositoryHost.GitHub,
        api: "/api/v3/user/repos",
        header: { authorization: "token secret-token" },
        body: { name: "settings", private: true }
      },
      {
        host: RepositoryHost.GitLab,
        api: "/api/v4/projects",
        header: { "private-token": "secret-token" },
        body: { name: "settings", visibility: "private" }
      }
    ].forEach(({ host, api, header, body }) => {
      it(`should create a repository on ${host} and upload to it`, async () => {
        const machine = new Machine();
        machine.config.syncMethod = SyncMethod.Gist;
        machine.config.repositoryUrl = "";
        machine.write("settings.json", '{ "a": 1 }');
        machine.use();

        window.showQuickPick = async (items: string[]) =>
          items.find(item => item.includes(host));
        const answers = [`${url}/`, "secret-token", "settings", "office"];
        window.showInputBox = async () => answers.shift();
        expect(await RepositorySetupService.SetupRepository()).to.equal(true);
        expect(created).to.deep.include({ url: api, body, ...header });

        await machine.upload();
        expect(errors).to.eql([]);
        expect(show("office", "vscode/User/settings.json")).to.contain("1");
      });
    });

    it("should be possible to return to the gist", async () => {
      const machine = new Machine();
      machine.write("settings.json", '{ "a": 1 }');
      await machine.upload();

      window.showQuickPick = async (items: string[]) => items[0];
      expect(await RepositorySetupService.SelectSyncMethod()).to.equal(true);
      gist = { id: "gist", owner: { login: "user" }, files: {} };
      machine.config.githubEnterpriseUrl = url;
      machine.config.token = "token";
      machine.config.lastDownload = new Date();
      machine.extConfig.gist = "gist";
      machine.extConfig.autoUpload = true;
      machine.write("settings.json", '{ "a": 2 }');
      await machine.upload();
      expect(Object.keys(gist.files)).to.have.members([
        "cloudSettings",
        "extensions.json",
        "settings.json"
      ]);
      expect(countCommits("master")).to.equal(1);
      expect(machine.watching).to.equal(1);

      // The local settings are replaced, so the repository is not up to date.
      machine.extConfig.forceDownload = true;
      await machine.download();
      machine.extConfig.forceDownload = false;
      machine.config.syncMethod = SyncMethod.Repository;
      await machine.download();
      expect(machine.read("settings.json")).to.equal('{ "a": 1 }');
      expect(errors).to.eql([]);
    });

    it("should report if a repository can not be created", async () => {
      let error: Error;
      try {
        await RepositorySetupService.CreateRepository(
          RepositoryHost.GitHub,
          url,
          "secret-token",
          "exists"
        );
      } catch (err) {
        error = err;
      }
      expect(error.message).to.contain("422");
    });
  });
});
