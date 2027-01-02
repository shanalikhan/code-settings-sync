import { execFile } from "child_process";

export interface IGitResult {
  stdout: string;
  stderr: string;
}

export type GitRunner = (args: string[], cwd: string) => Promise<IGitResult>;

export class GitError extends Error {
  public readonly stderr: string;

  constructor(message: string, stderr?: string) {
    super(message);
    this.stderr = stderr || "";
    Object.setPrototypeOf(this, GitError.prototype);
  }
}

const defaultRunner: GitRunner = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd: cwd || undefined,
        timeout: 180000,
        maxBuffer: 10 * 1024 * 1024,
        env: Object.assign({}, process.env, {
          // Never wait for an interactive credential/host-key prompt.
          GIT_TERMINAL_PROMPT: "0"
        })
      },
      (error, stdout, stderr) => {
        if (error) {
          const result: IGitResult = {
            stdout: stdout || "",
            stderr: stderr || ""
          };
          if (((error as unknown) as NodeJS.ErrnoException).code === "ENOENT") {
            reject(new GitError("git-executable-not-found", result.stderr));
          } else {
            reject(new GitError(result.stderr.trim(), result.stderr));
          }
        } else {
          resolve({ stdout: stdout || "", stderr: stderr || "" });
        }
      }
    );
  });

/**
 * Thin wrapper around the git command line executable.
 * Every method throws a GitError whose message/stderr carry the
 * git output so callers can classify failures (auth, not found, ...).
 */
export class GitClient {
  private readonly runner: GitRunner;

  constructor(runner?: GitRunner) {
    this.runner = runner || defaultRunner;
  }

  public async run(args: string[], cwd: string): Promise<string> {
    const result = await this.runner(args, cwd);
    return result.stdout;
  }

  public async tryRun(args: string[], cwd: string): Promise<IGitResult | null> {
    try {
      return await this.runner(args, cwd);
    } catch (err) {
      return null;
    }
  }

  public async isGitRepository(cwd: string): Promise<boolean> {
    const result = await this.tryRun(
      ["rev-parse", "--is-inside-work-tree", "--show-prefix"],
      cwd
    );
    return result !== null && result.stdout.replace(/\r/g, "") === "true\n\n";
  }

  public async clone(url: string, directory: string): Promise<void> {
    await this.run(["clone", "--", url, directory], "");
  }

  public async init(directory: string): Promise<void> {
    await this.run(["init"], directory);
  }

  public async remoteGetUrl(directory: string): Promise<string> {
    const result = await this.tryRun(
      ["config", "--get", "remote.origin.url"],
      directory
    );
    return result === null ? "" : result.stdout.trim();
  }

  public async remoteSetUrl(directory: string, url: string): Promise<void> {
    const existing = await this.remoteGetUrl(directory);
    if (existing === "") {
      await this.run(["remote", "add", "origin", url], directory);
    } else if (existing !== url) {
      await this.run(["remote", "set-url", "origin", url], directory);
    }
  }

  public async fetch(directory: string): Promise<void> {
    await this.run(["fetch", "--prune", "origin"], directory);
  }

  public async currentBranch(directory: string): Promise<string> {
    // symbolic-ref also reports the branch of an unborn HEAD.
    const symbolic = await this.tryRun(
      ["symbolic-ref", "--short", "HEAD"],
      directory
    );
    if (symbolic !== null) {
      const name = symbolic.stdout.trim();
      if (name !== "") {
        return name;
      }
    }
    const result = await this.tryRun(
      ["rev-parse", "--abbrev-ref", "HEAD"],
      directory
    );
    const name = result === null ? "" : result.stdout.trim();
    // A detached HEAD reports "HEAD".
    return name === "HEAD" ? "" : name;
  }

  public async localBranchExists(
    directory: string,
    branch: string
  ): Promise<boolean> {
    const result = await this.tryRun(
      ["rev-parse", "--verify", `refs/heads/${branch}`],
      directory
    );
    return result !== null;
  }

  public async remoteBranchExists(
    directory: string,
    branch: string
  ): Promise<boolean> {
    const result = await this.tryRun(
      ["rev-parse", "--verify", `refs/remotes/origin/${branch}`],
      directory
    );
    return result !== null;
  }

  /** git checkout <branch> - creates a tracking branch when possible. */
  public async checkout(directory: string, branch: string): Promise<void> {
    await this.run(["checkout", branch], directory);
  }

  /** git checkout -b <branch> from the current HEAD. */
  public async checkoutNew(directory: string, branch: string): Promise<void> {
    await this.run(["checkout", "-b", branch], directory);
  }

  public async resetHard(directory: string, revision: string): Promise<void> {
    await this.run(["reset", "--hard", revision], directory);
  }

  public async lsFiles(directory: string): Promise<string[]> {
    const output = await this.run(["ls-files", "-z"], directory);
    return output.split("\0").filter(line => line !== "");
  }

  public async readRemoteFile(
    directory: string,
    revision: string,
    filePath: string
  ): Promise<string> {
    const result = await this.tryRun(
      ["show", `${revision}:${filePath}`],
      directory
    );
    return result === null ? "" : result.stdout;
  }

  /**
   * Stage additions, modifications and deletions for the given
   * repository-relative paths only, leaving other files in the
   * working tree untouched.
   */
  public async addPaths(directory: string, paths: string[]): Promise<void> {
    if (paths.length === 0) {
      return;
    }
    await this.run(
      ["--literal-pathspecs", "add", "-A", "--", ...paths],
      directory
    );
  }

  public async statusPorcelain(directory: string): Promise<string> {
    const result = await this.run(["status", "--porcelain"], directory);
    return result.trim();
  }

  /**
   * Staged and unstaged changes to tracked files only - untracked
   * files the user may keep in the repository are ignored.
   */
  public async statusPorcelainTracked(directory: string): Promise<string> {
    const result = await this.run(
      ["status", "--porcelain", "--untracked-files=no"],
      directory
    );
    return result.trim();
  }

  /**
   * Gives the working copy a repository-local commit identity when the
   * user has not configured one, so machine generated commits work
   * out of the box without touching the global git config.
   */
  public async ensureCommitIdentity(directory: string): Promise<void> {
    const email = await this.tryRun(
      ["config", "--local", "--get", "user.email"],
      directory
    );
    if (email !== null && email.stdout.trim() !== "") {
      return;
    }
    await this.run(
      ["config", "--local", "user.name", "VS Code Settings Sync"],
      directory
    );
    await this.run(
      ["config", "--local", "user.email", "code-settings-sync@localhost"],
      directory
    );
  }

  public async commit(directory: string, message: string): Promise<void> {
    await this.run(["commit", "-m", message], directory);
  }

  public async push(
    directory: string,
    branch: string,
    options?: { force?: boolean; setUpstream?: boolean }
  ): Promise<void> {
    const args: string[] = ["push"];
    if (options && options.force) {
      args.push("--force-with-lease");
    }
    if (options && options.setUpstream) {
      args.push("--set-upstream");
    }
    args.push("origin", branch);
    await this.run(args, directory);
  }

  /** Number of local commits that are not on origin/<branch> yet. */
  public async unpushedCommitCount(
    directory: string,
    branch: string
  ): Promise<number> {
    const remoteExists = await this.remoteBranchExists(directory, branch);
    if (!remoteExists) {
      const result = await this.tryRun(
        ["rev-list", "--count", `refs/heads/${branch}`],
        directory
      );
      return result === null ? 0 : parseInt(result.stdout.trim(), 10) || 0;
    }
    const result = await this.tryRun(
      ["rev-list", "--count", `origin/${branch}..${branch}`],
      directory
    );
    return result === null ? 0 : parseInt(result.stdout.trim(), 10) || 0;
  }
}
