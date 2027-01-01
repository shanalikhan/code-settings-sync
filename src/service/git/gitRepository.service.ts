import * as fs from "fs-extra";
import * as path from "path";
import * as vscode from "vscode";

import Commons from "../../commons";
import localize from "../../localize";
import { CloudSettings } from "../../models/cloudSettings.model";
import { CustomConfig } from "../../models/customConfig.model";
import { GitConfig } from "../../models/git/git.model";
import { LocalConfig } from "../../models/localConfig.model";
import { SyncServiceBase } from "../syncServiceBase";
import { File, FileService } from "../file.service";
import { GitClient, GitError } from "./gitClient";
import GitPathUtil from "./gitPath.util";
import GitUrlUtil from "./gitUrl.util";

/**
 * Syncs the VS Code settings through a plain Git repository instead
 * of a GitHub gist. Upload commits and pushes the collected settings
 * files, download fetches the repository and resets the local working
 * copy to the remote branch (a force pull), then applies the files to
 * the user folder - exactly like the gist service, but through git.
 *
 * The git working copy lives below the extension global storage
 * folder, which is already part of ignoreUploadFolders, so switching
 * back to gist sync never uploads the git folder.
 */
export class GitRepositoryService extends SyncServiceBase {
  private static readonly WORKING_COPY_FOLDER = "git-repository";

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public async Export(_optArgument?: any[]): Promise<void> {
    const localConfig: LocalConfig = await this.state.commons.InitalizeSettings();
    const syncSetting = localConfig.extConfig;
    const customSettings = localConfig.customConfig;
    if (!customSettings.gitSettings) {
      customSettings.gitSettings = new GitConfig();
    }

    const repositoryUrl = await this.ResolveRepositoryUrl(customSettings);
    if (repositoryUrl === "") {
      return;
    }

    const dateNow = new Date();
    await this.state.watcher.HandleStopWatching();

    try {
      vscode.window.setStatusBarMessage(
        localize("cmd.gitRepository.info.uploading"),
        2000
      );

      const git = new GitClient();
      const workDir = this.workingDirectory;
      const authUrl = GitUrlUtil.withToken(
        repositoryUrl,
        customSettings.githubSettings.token
      );

      await this.EnsureWorkingCopy(git, workDir, authUrl);

      // Best effort: an offline machine can still commit and will get
      // a clear push error below if the remote stays unreachable.
      await git.tryRun(["fetch", "--prune", "origin"], workDir);

      const branch = await this.ResolveBranch(git, workDir, customSettings);

      // Bring the working copy in line with the remote branch first so
      // the upload is always a fast-forward push.
      const remoteBranchExists = await git.remoteBranchExists(workDir, branch);
      if (remoteBranchExists) {
        await git.resetHard(workDir, `origin/${branch}`);
      }

      const cloudSettingsName = this.state.environment.FILE_CLOUDSETTINGS_NAME;
      const cloudSettingsPath = path.join(workDir, cloudSettingsName);

      if (
        !(await this.ConfirmUploadWhenRemoteIsNewer(
          syncSetting.forceUpload,
          customSettings.gitSettings,
          cloudSettingsPath
        ))
      ) {
        await this.MaybeResumeWatching(syncSetting.autoUpload);
        return;
      }

      const collected = await this.CollectSettingFiles(
        syncSetting,
        customSettings,
        dateNow
      );
      if (!collected) {
        await this.MaybeResumeWatching(syncSetting.autoUpload);
        return;
      }

      const repositoryPaths: string[] = collected.allSettingFiles.map(file =>
        GitPathUtil.toRepositoryPath(file.gistName)
      );

      // The previous manifest (if any) tells us which files an earlier
      // upload put into the repository; anything missing from the new
      // set was deleted locally and has to be removed remotely.
      const previousFiles = await this.ReadManifestFiles(cloudSettingsPath);
      const staleFiles = GitPathUtil.findStaleFiles(
        previousFiles,
        repositoryPaths
      );

      // Nothing changed locally and nothing is waiting to be pushed:
      // skip the round trip, like the gist "already latest" check.
      if (
        staleFiles.length === 0 &&
        (await this.AreWorkingFilesIdentical(
          workDir,
          collected.allSettingFiles
        ))
      ) {
        const unpushed = await git.unpushedCommitCount(workDir, branch);
        if (unpushed === 0 && !syncSetting.forceUpload) {
          vscode.window.setStatusBarMessage("").dispose();
          vscode.window.setStatusBarMessage(
            localize("cmd.gitRepository.info.noChanges"),
            5000
          );
          await this.MaybeResumeWatching(syncSetting.autoUpload);
          return;
        }
      }

      for (const file of collected.allSettingFiles) {
        const repositoryPath = GitPathUtil.toRepositoryPath(file.gistName);
        const fullPath = path.join(workDir, repositoryPath);
        await fs.ensureDir(path.dirname(fullPath));
        let content = file.content;
        if (file.gistName === cloudSettingsName) {
          const cloudSett = JSON.parse(content);
          cloudSett.files = repositoryPaths;
          content = JSON.stringify(cloudSett);
        }
        await fs.writeFile(fullPath, content);
      }
      for (const staleFile of staleFiles) {
        await fs.remove(path.join(workDir, staleFile));
      }

      await git.addPaths(workDir, repositoryPaths.concat(staleFiles));

      const status = await git.statusPorcelainTracked(workDir);
      const unpushed = await git.unpushedCommitCount(workDir, branch);
      if (status === "" && unpushed === 0) {
        vscode.window.setStatusBarMessage("").dispose();
        vscode.window.setStatusBarMessage(
          localize("cmd.gitRepository.info.noChanges"),
          5000
        );
        await this.MaybeResumeWatching(syncSetting.autoUpload);
        return;
      }

      if (status !== "") {
        await git.commit(
          workDir,
          `Settings Sync upload ${dateNow.toISOString()}`
        );
      }

      vscode.window.setStatusBarMessage(
        localize("cmd.gitRepository.info.pushing"),
        3000
      );
      try {
        await git.push(workDir, branch, { setUpstream: true });
      } catch (pushErr) {
        const failure = pushErr as Error & GitError;
        const pushText = `${failure.message || ""} ${failure.stderr || ""}`;
        if (
          /non-fast-forward|fetch first|rejected|stale info/i.test(pushText) &&
          syncSetting.forceUpload
        ) {
          await git.push(workDir, branch, { force: true, setUpstream: true });
        } else if (
          /non-fast-forward|fetch first|rejected|stale info/i.test(pushText)
        ) {
          throw new GitError(
            localize("cmd.gitRepository.error.pushRejected"),
            (pushErr as GitError).stderr
          );
        } else {
          throw pushErr;
        }
      }

      await this.FinishUpload(
        localConfig,
        collected,
        dateNow,
        customSettings.gitSettings,
        [localize("cmd.gitRepository.info.uploaded")]
      );
    } catch (err) {
      Commons.LogException(err, this.ClassifyGitError(err), true);
      await this.MaybeResumeWatching(syncSetting.autoUpload);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public async Import(_optArgument?: any[]): Promise<void> {
    const localSettings: LocalConfig = await this.state.commons.InitalizeSettings();
    const syncSetting = localSettings.extConfig;
    const customSettings = localSettings.customConfig;
    if (!customSettings.gitSettings) {
      customSettings.gitSettings = new GitConfig();
    }

    const repositoryUrl = await this.ResolveRepositoryUrl(customSettings);
    if (repositoryUrl === "") {
      return;
    }

    await this.state.watcher.HandleStopWatching();

    try {
      vscode.window.setStatusBarMessage(
        localize("cmd.gitRepository.info.downloading"),
        2000
      );

      const git = new GitClient();
      const workDir = this.workingDirectory;
      const authUrl = GitUrlUtil.withToken(
        repositoryUrl,
        customSettings.githubSettings.token
      );

      await this.EnsureWorkingCopy(git, workDir, authUrl);
      await git.tryRun(["fetch", "--prune", "origin"], workDir);

      const branch = await this.ResolveBranch(git, workDir, customSettings);

      // Force pull: the working copy is a cache, the remote branch is
      // the source of truth, so uncommitted local state is discarded.
      const remoteBranchExists = await git.remoteBranchExists(workDir, branch);
      if (remoteBranchExists) {
        await git.resetHard(workDir, `origin/${branch}`);
      } else if (!(await git.localBranchExists(workDir, branch))) {
        throw new GitError(
          localize("cmd.gitRepository.error.branchMissing", branch)
        );
      }

      const cloudSettingsName = this.state.environment.FILE_CLOUDSETTINGS_NAME;
      const cloudSettingsPath = path.join(workDir, cloudSettingsName);

      if (await FileService.FileExists(cloudSettingsPath)) {
        const cloudSettingsContent = await FileService.ReadFile(
          cloudSettingsPath
        );
        const freshness = this.IsRemoteUpToDate(
          cloudSettingsContent,
          customSettings.gitSettings,
          syncSetting.forceDownload
        );
        if (freshness.upToDate) {
          vscode.window.setStatusBarMessage("").dispose();
          vscode.window.setStatusBarMessage(
            localize("cmd.downloadSettings.info.gotLatestVersion"),
            5000
          );
          return;
        }
        customSettings.gitSettings.lastDownload = freshness.remoteLastUpload;
      }

      const remoteFiles: Record<string, string> = {};
      const manifestFiles = await this.ReadManifestFiles(cloudSettingsPath);
      const trackedFiles =
        manifestFiles.length > 0 ? manifestFiles : await git.lsFiles(workDir);
      for (const repositoryPath of trackedFiles) {
        const fullPath = path.join(workDir, repositoryPath);
        if (await FileService.FileExists(fullPath)) {
          remoteFiles[
            GitPathUtil.toGistName(repositoryPath)
          ] = await FileService.ReadFile(fullPath);
        }
      }

      const updatedFiles = this.BuildUpdatedFiles(customSettings, remoteFiles);
      const applied = await this.ApplyUpdatedFiles(localSettings, updatedFiles);
      await this.FinishDownload(localSettings, applied);
    } catch (err) {
      Commons.LogException(err, this.ClassifyGitError(err), true);
      await this.MaybeResumeWatching(syncSetting.autoUpload);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public async IsConfigured(_optArgument?: any[]): Promise<boolean> {
    const customSettings = await this.state.commons.GetCustomSettings();
    return (
      customSettings != null &&
      customSettings.gitSettings != null &&
      (customSettings.gitSettings.repositoryUrl || "").trim() !== ""
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public async Reset(_optArgument?: any[]): Promise<void> {
    // The working copy is a cache of the remote repository; dropping
    // it forces a fresh clone on the next sync.
    await fs.remove(this.workingDirectory);
  }

  private get workingDirectory(): string {
    return path.resolve(
      this.state.context.globalStoragePath,
      GitRepositoryService.WORKING_COPY_FOLDER
    );
  }

  /**
   * Returns the expanded repository URL, asking the user for it (and
   * storing it) when the settings do not carry one yet.
   */
  private async ResolveRepositoryUrl(
    customSettings: CustomConfig
  ): Promise<string> {
    let repositoryUrl = (
      (customSettings.gitSettings &&
        customSettings.gitSettings.repositoryUrl) ||
      ""
    ).trim();
    if (repositoryUrl !== "") {
      return GitUrlUtil.expandShorthand(repositoryUrl);
    }
    const answer = await vscode.window.showInputBox({
      prompt: localize("cmd.gitRepository.prompt.repositoryUrl"),
      placeHolder: "https://github.com/user/repo.git or owner/repo",
      ignoreFocusOut: true
    });
    if (answer == null || answer.trim() === "") {
      void vscode.window.showInformationMessage(
        localize("cmd.gitRepository.error.noUrl")
      );
      return "";
    }
    repositoryUrl = GitUrlUtil.expandShorthand(answer.trim());
    customSettings.gitSettings.repositoryUrl = repositoryUrl;
    await this.state.commons.SetCustomSettings(customSettings);
    return repositoryUrl;
  }

  /**
   * Mirrors the gist "remote is newer" safety prompts: when the last
   * download is unknown or the remote branch carries newer cloud
   * settings, ask before replacing them.
   */
  private async ConfirmUploadWhenRemoteIsNewer(
    forceUpload: boolean,
    timestamps: { lastUpload: Date; lastDownload: Date },
    cloudSettingsPath: string
  ): Promise<boolean> {
    if (!(await FileService.FileExists(cloudSettingsPath))) {
      return true;
    }
    let remoteSett: CloudSettings;
    try {
      remoteSett = Object.assign(
        new CloudSettings(),
        JSON.parse(await FileService.ReadFile(cloudSettingsPath))
      );
    } catch (err) {
      // Unreadable cloud settings should not block the upload.
      return true;
    }

    const lastDownload = timestamps.lastDownload
      ? timestamps.lastDownload.toString()
      : "";
    if (lastDownload === "") {
      const message = await vscode.window.showInformationMessage(
        localize("common.prompt.gitForceUpload"),
        localize("common.button.yes"),
        localize("common.button.no")
      );
      if (message !== localize("common.button.yes")) {
        vscode.window.setStatusBarMessage(
          localize("cmd.updateSettings.info.uploadCanceled"),
          3000
        );
        return false;
      }
      return true;
    }

    const remoteNewer =
      new Date(remoteSett.lastUpload).getTime() >
      new Date(lastDownload).getTime();
    if (remoteNewer && !forceUpload) {
      const message = await vscode.window.showInformationMessage(
        localize("common.prompt.gitNewer"),
        localize("common.button.yes"),
        localize("common.button.no")
      );
      if (message !== localize("common.button.yes")) {
        vscode.window.setStatusBarMessage(
          localize("cmd.updateSettings.info.uploadCanceled"),
          3000
        );
        return false;
      }
    }
    return true;
  }

  /**
   * Compares the collected files against the working copy. The cloud
   * settings marker always carries a fresh timestamp, so it is excluded
   * from the comparison - the same way the gist upload skips it.
   */
  private async AreWorkingFilesIdentical(
    workDir: string,
    allSettingFiles: File[]
  ): Promise<boolean> {
    for (const file of allSettingFiles) {
      if (file.gistName === this.state.environment.FILE_CLOUDSETTINGS_NAME) {
        continue;
      }
      const repositoryPath = GitPathUtil.toRepositoryPath(file.gistName);
      const fullPath = path.join(workDir, repositoryPath);
      if (!(await FileService.FileExists(fullPath))) {
        return false;
      }
      const current = await FileService.ReadFile(fullPath);
      if (current !== file.content) {
        return false;
      }
    }
    return true;
  }

  private async ReadManifestFiles(
    cloudSettingsPath: string
  ): Promise<string[]> {
    if (!(await FileService.FileExists(cloudSettingsPath))) {
      return [];
    }
    try {
      const parsed = JSON.parse(await FileService.ReadFile(cloudSettingsPath));
      if (Array.isArray(parsed.files)) {
        const files: string[] = parsed.files;
        return files.filter(file => typeof file === "string");
      }
    } catch (err) {
      // Fall through: an unreadable manifest means no stale tracking.
    }
    return [];
  }

  private async EnsureWorkingCopy(
    git: GitClient,
    workDir: string,
    authUrl: string
  ): Promise<void> {
    if (await git.isGitRepository(workDir)) {
      await git.remoteSetUrl(workDir, authUrl);
      return;
    }
    if (await FileService.FileExists(workDir)) {
      // A directory is already present (pre-created or from an older
      // version): adopt it as the working copy.
      await git.init(workDir);
      await git.remoteSetUrl(workDir, authUrl);
    } else {
      await git.clone(authUrl, workDir);
    }
    await git.ensureCommitIdentity(workDir);
  }

  /**
   * Checks out the configured branch (creating it when needed) or
   * stays on the branch the working copy already has.
   */
  private async ResolveBranch(
    git: GitClient,
    workDir: string,
    customSettings: CustomConfig
  ): Promise<string> {
    const configured = (
      (customSettings.gitSettings && customSettings.gitSettings.branch) ||
      ""
    ).trim();
    if (configured !== "") {
      const localExists = await git.localBranchExists(workDir, configured);
      const remoteExists = await git.remoteBranchExists(workDir, configured);
      if (localExists || remoteExists) {
        // git checkout creates a tracking branch when only the remote
        // side exists.
        await git.checkout(workDir, configured);
      } else {
        await git.checkoutNew(workDir, configured);
      }
      return configured;
    }
    const current = await git.currentBranch(workDir);
    return current === "" ? "master" : current;
  }

  private async MaybeResumeWatching(autoUpload: boolean): Promise<void> {
    if (autoUpload) {
      await this.state.watcher.HandleStartWatching();
    }
  }

  /**
   * Turns git output into a message the user can act on.
   */
  private ClassifyGitError(err: Error): string {
    const stderr = err instanceof GitError ? err.stderr || "" : "";
    const text = `${err.message || ""} ${stderr}`;
    if (/git-executable-not-found|ENOENT/.test(text)) {
      return localize("cmd.gitRepository.error.gitNotFound");
    }
    if (
      /authentication failed|could not read (Username|Password)|Permission denied \(publickey\)|terminal prompts disabled|\b403\b|invalid username or token/i.test(
        text
      )
    ) {
      return localize("cmd.gitRepository.error.authFailed");
    }
    if (
      /repository not found|does not appear to be a git repository|\b404\b/i.test(
        text
      )
    ) {
      return localize("cmd.gitRepository.error.repoNotFound");
    }
    if (
      /Could not resolve host|unable to access|Failed to connect|Connection (refused|timed out)/i.test(
        text
      )
    ) {
      return localize("cmd.gitRepository.error.networkFailed");
    }
    return err.message || String(err);
  }
}
