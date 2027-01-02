import { expect } from "chai";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";

import { GitClient } from "../../src/service/git/gitClient";

describe("GitClient (real git)", function () {
  this.timeout(30000);

  let root: string;
  let remote: string;
  let work: string;
  let git: GitClient;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "sync-git-test-"));
    remote = path.join(root, "remote.git");
    work = path.join(root, "work");
    git = new GitClient();
    // --initial-branch needs git >= 2.28; fall back for older versions.
    const initResult = await git.tryRun(
      ["init", "--bare", "--initial-branch=master", remote],
      ""
    );
    if (initResult === null) {
      await git.run(["init", "--bare", remote], "");
      await git.run(["symbolic-ref", "HEAD", "refs/heads/master"], remote);
    }
    await fs.ensureDir(work);
    await git.init(work);
    await git.ensureCommitIdentity(work);
  });

  afterEach(async () => {
    await fs.remove(root);
  });

  it("should report repository state", async () => {
    expect(await git.isGitRepository(work)).to.equals(true);
    const nested = path.join(work, "nested");
    await fs.ensureDir(nested);
    expect(await git.isGitRepository(nested)).to.equals(false);
    expect(await git.isGitRepository(remote)).to.equals(false);
    expect(await git.isGitRepository(path.join(root, "missing"))).to.equals(
      false
    );
  });

  it("should commit, report status and count unpushed commits", async () => {
    await fs.writeFile(path.join(work, "settings.json"), '{"a":1}');
    expect(await git.statusPorcelainTracked(work)).to.equals("");

    await git.addPaths(work, ["settings.json"]);
    const status = await git.statusPorcelainTracked(work);
    expect(status).to.contain("settings.json");

    // Untracked files must not make the tracked-only status dirty.
    await fs.writeFile(path.join(work, "untracked.txt"), "x");
    expect(await git.statusPorcelainTracked(work)).to.equals(status);
    expect(await git.statusPorcelain(work)).to.contain("untracked.txt");

    expect(await git.unpushedCommitCount(work, "master")).to.equals(0);

    await git.commit(work, "initial");
    expect(await git.unpushedCommitCount(work, "master")).to.equals(1);

    await git.remoteSetUrl(work, remote);
    await git.push(work, "master", { setUpstream: true });
    expect(await git.unpushedCommitCount(work, "master")).to.equals(0);
    expect(await git.statusPorcelainTracked(work)).to.equals("");
  });

  it("should stage only the given paths", async () => {
    await fs.writeFile(path.join(work, "a.txt"), "a");
    await fs.writeFile(path.join(work, "b.txt"), "b");
    await git.addPaths(work, ["a.txt"]);
    await git.commit(work, "a");

    await fs.writeFile(path.join(work, "a.txt"), "a2");
    await fs.writeFile(path.join(work, "b.txt"), "b2");
    await git.addPaths(work, ["a.txt"]);
    const status = await git.statusPorcelainTracked(work);
    expect(status).to.contain("a.txt");
    expect(status).to.not.contain("b.txt");
  });

  it("should stage deletions for removed paths", async () => {
    await fs.writeFile(path.join(work, "a.txt"), "a");
    await git.addPaths(work, ["a.txt"]);
    await git.commit(work, "add a");

    await fs.remove(path.join(work, "a.txt"));
    await git.addPaths(work, ["a.txt"]);
    expect(await git.statusPorcelainTracked(work)).to.contain("a.txt");
    await git.commit(work, "remove a");

    expect(await git.lsFiles(work)).to.deep.equals([]);
  });

  it("should clone, list files and read remote files", async () => {
    await fs.writeFile(path.join(work, "settings.json"), '{"a":1}');
    await git.addPaths(work, ["settings.json"]);
    await git.commit(work, "initial");
    await git.remoteSetUrl(work, remote);
    await git.push(work, "master", { setUpstream: true });

    const cloneDir = path.join(root, "clone");
    await git.clone(remote, cloneDir);

    expect(await git.isGitRepository(cloneDir)).to.equals(true);
    expect(await git.currentBranch(cloneDir)).to.equals("master");
    expect(await git.lsFiles(cloneDir)).to.deep.equals(["settings.json"]);
    expect(
      await git.readRemoteFile(cloneDir, "HEAD", "settings.json")
    ).to.equals('{"a":1}');
    expect(
      await git.readRemoteFile(cloneDir, "HEAD", "missing.json")
    ).to.equals("");
  });

  it("should resolve branches and create tracking checkouts", async () => {
    await fs.writeFile(path.join(work, "a.txt"), "a");
    await git.addPaths(work, ["a.txt"]);
    await git.commit(work, "initial");
    await git.remoteSetUrl(work, remote);
    await git.push(work, "master", { setUpstream: true });
    await git.checkoutNew(work, "office");
    await fs.writeFile(path.join(work, "b.txt"), "b");
    await git.addPaths(work, ["b.txt"]);
    await git.commit(work, "office change");
    await git.push(work, "office", { setUpstream: true });

    expect(await git.localBranchExists(work, "office")).to.equals(true);
    expect(await git.remoteBranchExists(work, "office")).to.equals(true);
    expect(await git.remoteBranchExists(work, "nope")).to.equals(false);

    // A fresh clone can check the remote branch out with dwim checkout.
    const cloneDir = path.join(root, "clone2");
    await git.clone(remote, cloneDir);
    expect(await git.remoteBranchExists(cloneDir, "office")).to.equals(true);
    await git.checkout(cloneDir, "office");
    expect(await git.currentBranch(cloneDir)).to.equals("office");
  });

  it("should reset hard to the remote branch (force pull)", async () => {
    await fs.writeFile(path.join(work, "a.txt"), "a");
    await git.addPaths(work, ["a.txt"]);
    await git.commit(work, "initial");
    await git.remoteSetUrl(work, remote);
    await git.push(work, "master", { setUpstream: true });

    // Local divergence: an extra commit and a dirty file.
    await fs.writeFile(path.join(work, "a.txt"), "local change");
    await git.addPaths(work, ["a.txt"]);
    await git.commit(work, "local only");

    // Remote moves ahead from another "machine".
    const other = path.join(root, "other");
    await git.clone(remote, other);
    await git.ensureCommitIdentity(other);
    await fs.writeFile(path.join(other, "a.txt"), "remote change");
    await git.addPaths(other, ["a.txt"]);
    await git.commit(other, "remote change");
    await git.push(other, "master");

    expect(await git.currentBranch(work)).to.equals("master");
    await git.fetch(work);
    await git.resetHard(work, "origin/master");
    expect(
      await fs.readFile(path.join(work, "a.txt"), "utf8")
    ).to.equals("remote change");
  });

  it("should give the working copy a commit identity", async () => {
    const email = await git.run(
      ["config", "--local", "--get", "user.email"],
      work
    );
    expect(email.trim()).to.not.equals("");
    // Idempotent: does not throw when an identity already exists.
    await git.ensureCommitIdentity(work);
  });
});
