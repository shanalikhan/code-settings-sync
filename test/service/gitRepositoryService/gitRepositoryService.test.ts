import { execFile } from "child_process";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { expect } from "chai";

import { File } from "../../../src/service/file.service";
import {
  GitCommandError,
  GitErrorType,
  GitErrorUtil,
  GitRepositoryPathUtil,
  GitRepositoryService,
  GitUrlUtil
} from "../../../src/service/gitRepository.service";

function runGit(args: string[], cwd: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile("git", args, { cwd }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(stdout);
    });
  });
}

describe("GitUrlUtil", () => {
  describe("Normalize", () => {
    it("should expand the owner/repo shorthand", () => {
      expect(GitUrlUtil.Normalize("shanalikhan/code-settings-sync")).to.equals(
        "https://github.com/shanalikhan/code-settings-sync.git"
      );
    });

    it("should keep https urls as they are", () => {
      const url = "https://github.com/shanalikhan/code-settings-sync.git";
      expect(GitUrlUtil.Normalize(url)).to.equals(url);
    });

    it("should keep ssh urls as they are", () => {
      const url = "git@github.com:shanalikhan/code-settings-sync.git";
      expect(GitUrlUtil.Normalize(url)).to.equals(url);
    });

    it("should keep local paths as they are", () => {
      const local = "/Users/me/settings-repo";
      expect(GitUrlUtil.Normalize(local)).to.equals(local);
    });
  });

  describe("WithToken", () => {
    it("should embed the token in a github url", () => {
      expect(
        GitUrlUtil.WithToken(
          "https://github.com/shanalikhan/code-settings-sync.git",
          "abc123"
        )
      ).to.equals(
        "https://x-access-token:abc123@github.com/shanalikhan/code-settings-sync.git"
      );
    });

    it("should embed the token with the oauth2 user on other hosts", () => {
      expect(
        GitUrlUtil.WithToken(
          "https://gitlab.com/shanalikhan/code-settings-sync.git",
          "abc 123/x"
        )
      ).to.equals(
        "https://oauth2:abc%20123%2Fx@gitlab.com/shanalikhan/code-settings-sync.git"
      );
    });

    it("should use the oauth2 user for gitlab-style enterprise hosts", () => {
      expect(
        GitUrlUtil.WithToken(
          "https://git.mycompany.com/team/settings.git",
          "tok"
        )
      ).to.equals("https://oauth2:tok@git.mycompany.com/team/settings.git");
    });

    it("should convert ssh urls to https with the token", () => {
      expect(
        GitUrlUtil.WithToken(
          "git@github.com:shanalikhan/code-settings-sync.git",
          "tok"
        )
      ).to.equals(
        "https://x-access-token:tok@github.com/shanalikhan/code-settings-sync.git"
      );
    });

    it("should normalize the shorthand and embed the token", () => {
      expect(
        GitUrlUtil.WithToken("shanalikhan/code-settings-sync", "tok")
      ).to.equals(
        "https://x-access-token:tok@github.com/shanalikhan/code-settings-sync.git"
      );
    });

    it("should keep the normalized url untouched without a token", () => {
      expect(
        GitUrlUtil.WithToken("shanalikhan/code-settings-sync", "")
      ).to.equals("https://github.com/shanalikhan/code-settings-sync.git");
    });

    it("should keep local paths untouched even with a token", () => {
      const local = "/Users/me/settings-repo";
      expect(GitUrlUtil.WithToken(local, "tok")).to.equals(local);
    });
  });
});

describe("GitRepositoryPathUtil", () => {
  it("should split a flat gist name into a single segment", () => {
    expect(
      GitRepositoryPathUtil.GistNameToSegments("settings.json")
    ).to.deep.equals(["settings.json"]);
  });

  it("should split a nested gist name on the pipe separator", () => {
    expect(
      GitRepositoryPathUtil.GistNameToSegments(
        "snippets/vue.json|tailwind.json"
      )
    ).to.deep.equals(["snippets/vue.json", "tailwind.json"]);
  });

  it("should map customized-sync gist names into the customized_sync folder", () => {
    expect(
      GitRepositoryPathUtil.GistNameToSegments("|customized_sync|.htmlhintrc")
    ).to.deep.equals(["customized_sync", ".htmlhintrc"]);
  });

  it("should map the customized_sync folder back into a gist name", () => {
    expect(
      GitRepositoryPathUtil.SegmentsToGistName([
        "customized_sync",
        ".htmlhintrc"
      ])
    ).to.equals("|customized_sync|.htmlhintrc");
  });

  it("should join plain segments back into a gist name", () => {
    expect(
      GitRepositoryPathUtil.SegmentsToGistName(["snippets/vue.json"])
    ).to.equals("snippets/vue.json");
  });

  it("should build a repository-relative path at the root", () => {
    expect(
      GitRepositoryPathUtil.GistNameToRelativePath("", "settings.json")
    ).to.equals("settings.json");
  });

  it("should build a repository-relative path below the sub-directory", () => {
    expect(
      GitRepositoryPathUtil.GistNameToRelativePath(
        "vscode-settings",
        "settings.json"
      )
    ).to.equals("vscode-settings/settings.json");
  });

  it("should build a repository-relative path for customized-sync files", () => {
    expect(
      GitRepositoryPathUtil.GistNameToRelativePath(
        "vscode-settings",
        "|customized_sync|.htmlhintrc"
      )
    ).to.equals("vscode-settings/customized_sync/.htmlhintrc");
  });

  describe("IsSyncPath", () => {
    const knownFileNames = [
      "settings.json",
      "keybindings.json",
      "keybindingsMac.json",
      "extensions.json",
      "locale.json",
      "cloudSettings"
    ];
    const isSync = (relativePath: string) =>
      GitRepositoryPathUtil.IsSyncPath(
        relativePath.split("/"),
        "snippets",
        knownFileNames
      );

    it("should accept the known top-level settings files", () => {
      expect(isSync("settings.json")).to.be.true;
      expect(isSync("cloudSettings")).to.be.true;
    });

    it("should accept customized-sync files", () => {
      expect(isSync("customized_sync/.htmlhintrc")).to.be.true;
    });

    it("should accept snippet files", () => {
      expect(isSync("snippets/vue.json")).to.be.true;
    });

    it("should reject files that belong to the repository", () => {
      expect(isSync("README.md")).to.be.false;
      expect(isSync(".gitignore")).to.be.false;
      expect(isSync("docs/readme.md")).to.be.false;
    });

    it("should reject empty paths", () => {
      expect(isSync("")).to.be.false;
      expect(GitRepositoryPathUtil.IsSyncPath([], "snippets", [])).to.be.false;
    });
  });
});

describe("GitErrorUtil", () => {
  it("should classify a missing git binary", () => {
    const error = new GitCommandError(["clone"], "ENOENT", "");
    expect(GitErrorUtil.Type(error)).to.equals(GitErrorType.MissingGit);
    expect(GitErrorUtil.MessageKey(error)).to.equals("common.error.gitMissing");
  });

  it("should classify authentication failures", () => {
    const error = new GitCommandError(
      ["push"],
      1,
      "remote: Invalid username or token.\nfatal: Authentication failed"
    );
    expect(GitErrorUtil.Type(error)).to.equals(GitErrorType.Authentication);
    expect(GitErrorUtil.MessageKey(error)).to.equals(
      "common.error.gitAuthentication"
    );
  });

  it("should classify http 403 permission denied as authentication", () => {
    const error = new GitCommandError(
      ["clone"],
      128,
      "remote: HTTP 403: Permission denied\nfatal: Authentication failed"
    );
    expect(GitErrorUtil.Type(error)).to.equals(GitErrorType.Authentication);
  });

  it("should classify missing repositories", () => {
    const error = new GitCommandError(
      ["clone"],
      128,
      "remote: Repository not found.\nfatal: repository not found"
    );
    expect(GitErrorUtil.Type(error)).to.equals(GitErrorType.RepositoryNotFound);
    expect(GitErrorUtil.MessageKey(error)).to.equals(
      "common.error.gitNotFound"
    );
  });

  it("should classify http 404 as repository not found", () => {
    const error = new GitCommandError(
      ["clone"],
      128,
      "fatal: ... HTTP 404: Not Found"
    );
    expect(GitErrorUtil.Type(error)).to.equals(GitErrorType.RepositoryNotFound);
  });

  it("should classify non-fast-forward pushes", () => {
    const error = new GitCommandError(
      ["push"],
      1,
      "! [rejected] master -> master (non-fast-forward)\nhint: Update a ref with 'git fetch first'"
    );
    expect(GitErrorUtil.Type(error)).to.equals(GitErrorType.NonFastForward);
    expect(GitErrorUtil.MessageKey(error)).to.equals(
      "common.error.gitNonFastForward"
    );
  });

  it("should classify plain errors as unknown", () => {
    const error = new Error("something exploded");
    expect(GitErrorUtil.Type(error)).to.equals(GitErrorType.Unknown);
    expect(GitErrorUtil.MessageKey(error)).to.equals("common.error.message");
  });

  it("should classify non-git errors as unknown", () => {
    expect(GitErrorUtil.Type(undefined)).to.equals(GitErrorType.Unknown);
  });
});

describe("GitRepositoryService", function() {
  this.timeout(30000);

  let workRoot: string;
  let bare: string;
  let cloneFolder: string;
  const git = new GitRepositoryService();

  const options = {
    get url() {
      return bare;
    },
    branch: "master",
    token: ""
  };

  before(async () => {
    workRoot = await fs.mkdtemp(path.join(os.tmpdir(), "css-git-repo-"));
    bare = path.join(workRoot, "remote.git");
    cloneFolder = path.join(workRoot, "clone");

    await fs.mkdirs(bare);
    await runGit(["init", "--bare", "."], bare);
    // pin the initial branch name (git < 2.28 has no `init -b` for bare).
    await runGit(["symbolic-ref", "HEAD", "refs/heads/master"], bare);
  });

  after(async () => {
    await fs.remove(workRoot);
  });

  it("should initialize an empty repository and push the first files", async () => {
    await git.EnsureRepository(cloneFolder, options);
    expect(await git.IsRepository(cloneFolder)).to.be.true;

    await git.WriteRepositoryFile(
      cloneFolder,
      "",
      new File(
        "settings.json",
        '{ "editor.tabSize": 4 }',
        null,
        "settings.json"
      )
    );
    await git.WriteRepositoryFile(
      cloneFolder,
      "",
      new File(
        "cloudSettings",
        '{"lastUpload":"2026-12-28T00:00:00.000Z"}',
        null,
        "cloudSettings"
      )
    );

    const committed = await git.StageAndCommit(cloneFolder, "test upload");
    expect(committed).to.be.true;

    await git.Push(cloneFolder, "master");

    const tracked = await git.ListTrackedFiles(cloneFolder);
    expect(tracked).to.include("settings.json");
    expect(tracked).to.include("cloudSettings");
  });

  it("should report a clean working tree as nothing to commit", async () => {
    const committed = await git.StageAndCommit(cloneFolder, "test upload 2");
    expect(committed).to.be.false;
  });

  it("should write files below the sub-directory", async () => {
    await git.WriteRepositoryFile(
      cloneFolder,
      "vscode-settings",
      new File(
        "settings.json",
        '{ "editor.tabSize": 2 }',
        null,
        "settings.json"
      )
    );
    await git.WriteRepositoryFile(
      cloneFolder,
      "vscode-settings",
      new File(".htmlhintrc", "{}", null, "|customized_sync|.htmlhintrc")
    );

    const committed = await git.StageAndCommit(
      cloneFolder,
      "sub-directory upload"
    );
    expect(committed).to.be.true;

    const tracked = await git.ListTrackedFiles(cloneFolder);
    expect(tracked).to.include("vscode-settings/settings.json");
    expect(tracked).to.include("vscode-settings/customized_sync/.htmlhintrc");

    await git.Push(cloneFolder, "master");
  });

  it("should list the working tree files of a sub-directory", async () => {
    const files = await git.ListWorkingTreeFiles(
      cloneFolder,
      "vscode-settings"
    );
    expect(files.sort()).to.deep.equals([
      "customized_sync/.htmlhintrc",
      "settings.json"
    ]);
  });

  it("should read and remove a repository file", async () => {
    const file = await git.ReadRepositoryFile(
      cloneFolder,
      "vscode-settings",
      "settings.json"
    );
    expect(file).to.not.equals(null);
    expect(file.gistName).to.equals("settings.json");
    expect(file.content).to.equals('{ "editor.tabSize": 2 }');

    const missing = await git.ReadRepositoryFile(
      cloneFolder,
      "vscode-settings",
      "nope.json"
    );
    expect(missing).to.equals(null);

    await git.RemoveRepositoryFile(
      cloneFolder,
      "vscode-settings",
      "settings.json"
    );
    expect(
      await git.ReadRepositoryFile(
        cloneFolder,
        "vscode-settings",
        "settings.json"
      )
    ).to.equals(null);
  });

  it("should pull the pushed files into a second clone", async () => {
    const second = path.join(workRoot, "clone2");

    await git.EnsureRepository(second, options);
    await git.ForcePull(second, "master");

    const file = await git.ReadRepositoryFile(second, "", "settings.json");
    expect(file.content).to.equals('{ "editor.tabSize": 4 }');

    const nested = await git.ReadRepositoryFile(
      second,
      "vscode-settings",
      "|customized_sync|.htmlhintrc"
    );
    expect(nested.content).to.equals("{}");
  });

  it("should create a branch that does not exist on the remote yet", async () => {
    await git.CheckoutBranch(cloneFolder, "office");

    await git.WriteRepositoryFile(
      cloneFolder,
      "",
      new File(
        "settings.json",
        '{ "editor.tabSize": 8 }',
        null,
        "settings.json"
      )
    );
    const committed = await git.StageAndCommit(cloneFolder, "office upload");
    expect(committed).to.be.true;

    await git.Push(cloneFolder, "office");

    const third = path.join(workRoot, "clone3");
    await git.EnsureRepository(third, {
      url: bare,
      branch: "office",
      token: ""
    });
    await git.ForcePull(third, "office");

    const file = await git.ReadRepositoryFile(third, "", "settings.json");
    expect(file.content).to.equals('{ "editor.tabSize": 8 }');
  });

  it("should pull again when the remote branch moved ahead", async () => {
    // the previous test left the clone on the office branch
    await git.CheckoutBranch(cloneFolder, "master");

    // simulate another machine pushing to master while this clone exists
    const other = path.join(workRoot, "otherMachine");
    await git.EnsureRepository(other, options);
    await git.ForcePull(other, "master");

    await git.WriteRepositoryFile(
      other,
      "",
      new File(
        "settings.json",
        '{ "editor.tabSize": 16 }',
        null,
        "settings.json"
      )
    );
    await git.StageAndCommit(other, "remote change");
    await git.Push(other, "master");

    // the original clone still holds the old content until it pulls
    const stale = await git.ReadRepositoryFile(
      cloneFolder,
      "",
      "settings.json"
    );
    expect(stale.content).to.equals('{ "editor.tabSize": 4 }');

    await git.ForcePull(cloneFolder, "master");
    const updated = await git.ReadRepositoryFile(
      cloneFolder,
      "",
      "settings.json"
    );
    expect(updated.content).to.equals('{ "editor.tabSize": 16 }');
  });
});
