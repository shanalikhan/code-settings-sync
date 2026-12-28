import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

import Commons from "./commons";
import { OsType, SyncMethod } from "./enums";
import localize from "./localize";
import * as lockfile from "./lockfile";
import { CloudSettings } from "./models/cloudSettings.model";
import { CustomConfig } from "./models/customConfig.model";
import { ExtensionConfig } from "./models/extensionConfig.model";
import { LocalConfig } from "./models/localConfig.model";
import PragmaUtil from "./pragmaUtil";
import { File, FileService } from "./service/file.service";
import { GitHubService } from "./service/github.service";
import {
  GitErrorType,
  GitErrorUtil,
  GitRepositoryPathUtil,
  GitRepositoryService
} from "./service/gitRepository.service";
import { ExtensionInformation, PluginService } from "./service/plugin.service";
import { state } from "./state";

export interface ICollectedFiles {
  files: File[];
  uploadedExtensions: ExtensionInformation[];
  ignoredExtensions: ExtensionInformation[];
}

export class Sync {
  /**
   * Run when extension have been activated
   */
  public async bootstrap(): Promise<void> {
    state.commons = new Commons();

    await state.commons.StartMigrationProcess();
    const startUpSetting = await state.commons.GetSettings();
    const startUpCustomSetting = await state.commons.GetCustomSettings();

    if (startUpSetting) {
      const tokenAvailable: boolean =
        startUpCustomSetting.token != null && startUpCustomSetting.token !== "";
      const gistAvailable: boolean =
        startUpSetting.gist != null && startUpSetting.gist !== "";
      const repositoryAvailable: boolean =
        startUpSetting.gitRepository != null &&
        startUpSetting.gitRepository !== "";
      const syncTargetAvailable: boolean = gistAvailable || repositoryAvailable;

      if (!startUpCustomSetting.downloadPublicGist && !tokenAvailable) {
        if (state.commons.webviewService.IsLandingPageEnabled()) {
          state.commons.webviewService.OpenLandingPage();
          return;
        }
      }

      if (syncTargetAvailable) {
        if (startUpSetting.autoDownload) {
          vscode.commands
            .executeCommand("extension.downloadSettings")
            .then(async () => {
              if (
                startUpSetting.autoUpload &&
                tokenAvailable &&
                syncTargetAvailable
              ) {
                await state.commons.HandleStartWatching();
                return;
              }
            });
        } else {
          if (
            startUpSetting.autoUpload &&
            tokenAvailable &&
            syncTargetAvailable
          ) {
            await state.commons.HandleStartWatching();
            return;
          }
        }
      }
    }
  }

  /**
   * Upload settings to github gist or to a git repository, depending on the
   * configured sync method (issue #413).
   */
  public async upload(optArgument?: string): Promise<void> {
    // @ts-ignore
    // const args = arguments;
    let github: GitHubService = null;
    const localConfig = await state.commons.InitalizeSettings();

    if (!localConfig.customConfig.token) {
      state.commons.webviewService.OpenLandingPage("extension.updateSettings");
      return;
    }

    if (
      state.commons.GetSyncMethod(localConfig.extConfig) ===
      SyncMethod.Repository
    ) {
      try {
        await this.uploadRepository(localConfig);
      } catch (error) {
        this.LogGitException(error);
      }
      return;
    }

    const allSettingFiles: File[] = [];
    let uploadedExtensions: ExtensionInformation[] = [];
    const ignoredExtensions: ExtensionInformation[] = [];
    const dateNow = new Date();
    await state.commons.HandleStopWatching();

    try {
      localConfig.publicGist = false;
      if (optArgument && optArgument === "publicGIST") {
        localConfig.publicGist = true;
      }

      github = new GitHubService(
        localConfig.customConfig.token,
        localConfig.customConfig.githubEnterpriseUrl
      );

      await startGitProcess.call(
        this,
        localConfig.extConfig,
        localConfig.customConfig
      );
    } catch (error) {
      Commons.LogException(error, state.commons.ERROR_MESSAGE, true);
      return;
    }

    async function startGitProcess(
      syncSetting: ExtensionConfig,
      customSettings: CustomConfig
    ) {
      vscode.window.setStatusBarMessage(
        localize("cmd.updateSettings.info.uploading"),
        2000
      );

      if (customSettings.downloadPublicGist) {
        if (customSettings.token == null || customSettings.token === "") {
          vscode.window.showInformationMessage(
            localize("cmd.updateSettings.warning.noToken")
          );

          return;
        }
      }

      vscode.window.setStatusBarMessage(
        localize("cmd.updateSettings.info.readding"),
        2000
      );

      const collected = await this.CollectUploadFiles(
        syncSetting,
        customSettings,
        dateNow
      );
      if (!collected) {
        return;
      }
      allSettingFiles.push(...collected.files);
      uploadedExtensions = collected.uploadedExtensions;
      ignoredExtensions.push(...collected.ignoredExtensions);

      let completed: boolean = false;

      let newGIST: boolean = false;
      try {
        if (syncSetting.gist == null || syncSetting.gist === "") {
          if (customSettings.askGistDescription) {
            customSettings.gistDescription = await state.commons.AskGistDescription();
          }
          newGIST = true;
          const gistID = await github.CreateEmptyGIST(
            localConfig.publicGist,
            customSettings.gistDescription
          );
          if (gistID) {
            syncSetting.gist = gistID;
            vscode.window.setStatusBarMessage(
              localize("cmd.updateSettings.info.newGistCreated"),
              2000
            );
          } else {
            vscode.window.showInformationMessage(
              localize("cmd.updateSettings.error.newGistCreateFail")
            );
            return;
          }
        }

        let gistObj = await github.ReadGist(syncSetting.gist);

        if (!gistObj) {
          return;
        }

        if (gistObj.data.owner !== null) {
          const gistOwnerName: string = gistObj.data.owner.login.trim();
          if (github.userName != null) {
            const userName: string = github.userName.trim();
            if (gistOwnerName !== userName) {
              Commons.LogException(
                null,
                "Sync : You cant edit GIST for user : " +
                  gistObj.data.owner.login,
                true,
                () => {
                  console.log("Sync : Current User : " + "'" + userName + "'");
                  console.log(
                    "Sync : Gist Owner User : " + "'" + gistOwnerName + "'"
                  );
                }
              );
              return;
            }
          }
        }

        if (gistObj.data.public === true) {
          localConfig.publicGist = true;
        }

        if (
          !allSettingFiles.some(fileToUpload => {
            if (fileToUpload.gistName === "cloudSettings") {
              return false;
            }
            if (!gistObj.data.files[fileToUpload.gistName]) {
              return true;
            }
            if (
              gistObj.data.files[fileToUpload.gistName].content !==
              fileToUpload.content
            ) {
              console.info(`Sync: file ${fileToUpload.gistName} has changed`);
              return true;
            }
          })
        ) {
          // Gist files are the same as the local files.
          if (!localConfig.extConfig.forceUpload) {
            vscode.window.setStatusBarMessage(
              localize("cmd.updateSettings.info.gotLatestVersion"),
              5000
            );
            // Exit early to avoid unneeded upload.
            return;
          }
          // Fall through to upload code for forced upload case.
        } else {
          // Gist files are different from the local files.
          const gistNewer = await github.IsGistNewer(
            syncSetting.gist,
            customSettings.lastDownload
          );
          if (!customSettings.lastDownload) {
            // Unable to compare the last gist upload time with the
            // last download time, so ask user to force upload.
            const message = await vscode.window.showInformationMessage(
              localize("common.prompt.gistForceUpload"),
              localize("common.button.yes"),
              localize("common.button.no")
            );
            if (message !== localize("common.button.yes")) {
              vscode.window.setStatusBarMessage(
                localize("cmd.updateSettings.info.uploadCanceled"),
                3000
              );
              return;
            }
            // Fall through to upload code for one-time forced upload.
          } else if (gistNewer && !localConfig.extConfig.forceUpload) {
            // Last local download is prior to the last gist upload, so
            // the local settings may be out of date.
            const message = await vscode.window.showInformationMessage(
              localize("common.prompt.gistNewer"),
              localize("common.button.yes"),
              localize("common.button.no")
            );
            if (message !== localize("common.button.yes")) {
              vscode.window.setStatusBarMessage(
                localize("cmd.updateSettings.info.uploadCanceled"),
                3000
              );
              return;
            }
            // Fall through to upload code for one-time forced upload.
          }
          // !gistNewer: Last local download is later or the same as last Gist upload,
          // so OK to upload - fall through to upload code below.
        }

        vscode.window.setStatusBarMessage(
          localize("cmd.updateSettings.info.uploadingFile"),
          3000
        );

        gistObj = github.UpdateGIST(gistObj, allSettingFiles);
        completed = await github.SaveGIST(gistObj.data);
        if (!completed) {
          vscode.window.showErrorMessage(
            localize("cmd.updateSettings.error.gistNotSave")
          );
          return;
        }
      } catch (err) {
        Commons.LogException(err, state.commons.ERROR_MESSAGE, true);
        return;
      }

      if (completed) {
        try {
          customSettings.lastUpload = dateNow;
          customSettings.lastDownload = dateNow;
          await state.commons.SaveSettings(syncSetting);
          await state.commons.SetCustomSettings(customSettings);
          if (newGIST) {
            vscode.window.showInformationMessage(
              localize(
                "cmd.updateSettings.info.uploadingDone",
                syncSetting.gist
              )
            );
          }

          if (optArgument && optArgument === "publicGIST") {
            vscode.window.showInformationMessage(
              localize("cmd.updateSettings.info.shareGist")
            );
          }

          if (!syncSetting.quietSync) {
            state.commons.ShowSummaryOutput(
              true,
              allSettingFiles,
              null,
              uploadedExtensions,
              ignoredExtensions,
              localConfig
            );
            vscode.window.setStatusBarMessage("").dispose();
          } else {
            vscode.window.setStatusBarMessage("").dispose();
            vscode.window.setStatusBarMessage(
              localize("cmd.updateSettings.info.uploadingSuccess"),
              5000
            );
          }
          if (syncSetting.autoUpload) {
            await state.commons.HandleStartWatching();
          }
        } catch (err) {
          Commons.LogException(err, state.commons.ERROR_MESSAGE, true);
        }
      }
    }
  }

  /**
   * Download setting from github gist or from a git repository, depending
   * on the configured sync method (issue #413).
   */
  public async download(): Promise<void> {
    const localSettings: LocalConfig = await state.commons.InitalizeSettings();

    if (
      state.commons.GetSyncMethod(localSettings.extConfig) ===
      SyncMethod.Repository
    ) {
      if (!localSettings.extConfig.gitRepository) {
        state.commons.webviewService.OpenLandingPage(
          "extension.downloadSettings"
        );
        return;
      }

      await state.commons.HandleStopWatching();

      try {
        await this.downloadRepository(localSettings);
      } catch (err) {
        this.LogGitException(err);
      }
      return;
    }

    if (
      localSettings.customConfig.downloadPublicGist
        ? !localSettings.extConfig.gist
        : !localSettings.customConfig.token || !localSettings.extConfig.gist
    ) {
      state.commons.webviewService.OpenLandingPage(
        "extension.downloadSettings"
      );
      return;
    }

    await state.commons.HandleStopWatching();

    try {
      await StartDownload.call(
        this,
        localSettings.extConfig,
        localSettings.customConfig
      );
    } catch (err) {
      Commons.LogException(err, state.commons.ERROR_MESSAGE, true);
      return;
    }

    async function StartDownload(
      syncSetting: ExtensionConfig,
      customSettings: CustomConfig
    ) {
      const github = new GitHubService(
        customSettings.token,
        customSettings.githubEnterpriseUrl
      );
      vscode.window.setStatusBarMessage("").dispose();
      vscode.window.setStatusBarMessage(
        localize("cmd.downloadSettings.info.readdingOnline"),
        2000
      );

      const res = await github.ReadGist(syncSetting.gist);

      if (!res) {
        return;
      }

      if (res.data.public === true) {
        localSettings.publicGist = true;
      }
      if (
        Object.keys(res.data.files).indexOf(
          state.environment.FILE_CLOUDSETTINGS_NAME
        ) > -1
      ) {
        const cloudSettGist: object = JSON.parse(
          res.data.files[state.environment.FILE_CLOUDSETTINGS_NAME].content
        );
        const cloudSett: CloudSettings = Object.assign(
          new CloudSettings(),
          cloudSettGist
        );

        const lastUploadStr: string = customSettings.lastUpload
          ? customSettings.lastUpload.toString()
          : "";
        const lastDownloadStr: string = customSettings.lastDownload
          ? customSettings.lastDownload.toString()
          : "";

        let upToDate: boolean = false;
        if (lastDownloadStr !== "") {
          upToDate =
            new Date(lastDownloadStr).getTime() ===
            new Date(cloudSett.lastUpload).getTime();
        }

        if (lastUploadStr !== "") {
          upToDate =
            upToDate ||
            new Date(lastUploadStr).getTime() ===
              new Date(cloudSett.lastUpload).getTime();
        }

        if (!syncSetting.forceDownload) {
          if (upToDate) {
            vscode.window.setStatusBarMessage("").dispose();
            vscode.window.setStatusBarMessage(
              localize("cmd.downloadSettings.info.gotLatestVersion"),
              5000
            );
            return;
          }
        }
        customSettings.lastDownload = cloudSett.lastUpload;
      }

      const updatedFiles: File[] = this.BuildUpdatedFiles(
        res.data.files,
        customSettings
      );

      const appliedExtensions = await this.ApplyUpdatedFiles(
        updatedFiles,
        customSettings,
        syncSetting,
        localSettings
      );

      await this.CompleteDownload(
        localSettings,
        customSettings,
        syncSetting,
        updatedFiles,
        appliedExtensions.addedExtensions,
        appliedExtensions.deletedExtensions
      );
    }
  }
  /**
   * Reset the setting to Sync
   */
  public async reset(): Promise<void> {
    let extSettings: ExtensionConfig = null;
    let localSettings: CustomConfig = null;

    vscode.window.setStatusBarMessage(
      localize("cmd.resetSettings.info.resetting"),
      2000
    );

    try {
      extSettings = new ExtensionConfig();
      localSettings = new CustomConfig();

      await Promise.all([
        state.context.globalState.update("landingPage.dontShowThisAgain", false)
      ]);

      const [extSaved, customSaved, lockExist] = await Promise.all([
        state.commons.SaveSettings(extSettings),
        state.commons.SetCustomSettings(localSettings),
        FileService.FileExists(state.environment.FILE_SYNC_LOCK)
      ]);

      if (!lockExist) {
        fs.closeSync(fs.openSync(state.environment.FILE_SYNC_LOCK, "w"));
      }

      // check is sync locking
      if (await lockfile.Check(state.environment.FILE_SYNC_LOCK)) {
        await lockfile.Unlock(state.environment.FILE_SYNC_LOCK);
      }

      if (extSaved && customSaved) {
        vscode.window.showInformationMessage(
          localize("cmd.resetSettings.info.settingClear")
        );
      }

      state.commons.webviewService.UpdateSettingsPage(
        localSettings,
        extSettings
      );
    } catch (err) {
      Commons.LogException(
        err,
        "Sync : Unable to clear settings. Error Logged on console. Please open an issue.",
        true
      );
    }
  }
  public async how() {
    return vscode.commands.executeCommand(
      "vscode.open",
      vscode.Uri.parse(
        "http://shanalikhan.github.io/2015/12/15/Visual-Studio-Code-Sync-Settings.html"
      )
    );
  }
  public async advance() {
    const setting: ExtensionConfig = await state.commons.GetSettings();
    const customSettings: CustomConfig = await state.commons.GetCustomSettings();
    if (customSettings == null) {
      vscode.window
        .showInformationMessage(
          localize("cmd.otherOptions.triggerReset"),
          localize("common.button.yes")
        )
        .then(val => {
          if (val === localize("common.button.yes")) {
            vscode.commands.executeCommand("extension.resetSettings");
          }
        });
    }
    const localSetting: LocalConfig = new LocalConfig();
    const tokenAvailable: boolean =
      customSettings.token != null && customSettings.token !== "";
    const gistAvailable: boolean = setting.gist != null && setting.gist !== "";

    const items: string[] = [
      "cmd.otherOptions.openSettingsPage",
      "cmd.otherOptions.editLocalSetting",
      "cmd.otherOptions.shareSetting",
      "cmd.otherOptions.downloadSetting",
      "cmd.otherOptions.toggleForceDownload",
      "cmd.otherOptions.toggleForceUpload",
      "cmd.otherOptions.toggleAutoUpload",
      "cmd.otherOptions.toggleAutoDownload",
      "cmd.otherOptions.toggleSummaryPage",
      "cmd.otherOptions.customizedSync",
      "cmd.otherOptions.downloadCustomFile",
      "cmd.otherOptions.joinCommunity",
      "cmd.otherOptions.openIssue",
      "cmd.otherOptions.releaseNotes"
    ].map(localize);

    let selectedItem: number = 0;
    let settingChanged: boolean = false;

    const item = await vscode.window.showQuickPick(items);

    // if not pick anyone, do nothing
    if (!item) {
      return;
    }

    const index = items.findIndex(v => v === item);

    const handlerMap = [
      async () => {
        state.commons.webviewService.OpenSettingsPage(customSettings, setting);
      },
      async () => {
        const file: vscode.Uri = vscode.Uri.file(
          state.environment.FILE_CUSTOMIZEDSETTINGS
        );
        fs.openSync(file.fsPath, "r");
        const document = await vscode.workspace.openTextDocument(file);
        await vscode.window.showTextDocument(
          document,
          vscode.ViewColumn.One,
          true
        );
      },
      async () => {
        // share public gist
        const answer = await vscode.window.showInformationMessage(
          localize("cmd.otherOptions.shareSetting.beforeConfirm"),
          "Yes"
        );

        if (answer === "Yes") {
          localSetting.publicGist = true;
          settingChanged = true;
          setting.gist = "";
          selectedItem = 1;
          customSettings.downloadPublicGist = false;
          await state.commons.SetCustomSettings(customSettings);
        }
      },
      async () => {
        // Download Settings from Public GIST
        selectedItem = 2;
        customSettings.downloadPublicGist = true;
        settingChanged = true;
        await state.commons.SetCustomSettings(customSettings);
      },
      async () => {
        // toggle force download
        selectedItem = 3;
        settingChanged = true;
        setting.forceDownload = !setting.forceDownload;
      },
      async () => {
        // toggle force upload
        selectedItem = 4;
        settingChanged = true;
        setting.forceUpload = !setting.forceUpload;
      },
      async () => {
        // toggle auto upload
        selectedItem = 5;
        settingChanged = true;
        setting.autoUpload = !setting.autoUpload;
      },
      async () => {
        // auto download on startup
        selectedItem = 6;
        settingChanged = true;
        if (!setting) {
          vscode.commands.executeCommand("extension.HowSettings");
          return;
        }
        if (!gistAvailable) {
          vscode.commands.executeCommand("extension.HowSettings");
          return;
        }

        setting.autoDownload = !setting.autoDownload;
      },
      async () => {
        // page summary toggle
        selectedItem = 7;
        settingChanged = true;

        if (!tokenAvailable || !gistAvailable) {
          vscode.commands.executeCommand("extension.HowSettings");
          return;
        }
        setting.quietSync = !setting.quietSync;
      },
      async () => {
        // add customized sync file
        const options: vscode.InputBoxOptions = {
          ignoreFocusOut: true,
          placeHolder: localize("cmd.otherOptions.customizedSync.placeholder"),
          prompt: localize("cmd.otherOptions.customizedSync.prompt")
        };
        const input = await vscode.window.showInputBox(options);

        if (input) {
          const fileName: string = FileService.ExtractFileName(input);
          if (fileName === "") {
            return;
          }
          customSettings.customFiles[fileName] = input;
          const done: boolean = await state.commons.SetCustomSettings(
            customSettings
          );
          if (done) {
            vscode.window.showInformationMessage(
              localize("cmd.otherOptions.customizedSync.done", fileName)
            );
          }
        }
      },
      async () => {
        // Import customized sync file to workspace
        const customFiles = await this.getCustomFilesFromGist(
          customSettings,
          setting
        );
        if (customFiles.length < 1) {
          return;
        }
        const options: vscode.QuickPickOptions = {
          ignoreFocusOut: true,
          placeHolder: localize(
            "cmd.otherOptions.downloadCustomFile.placeholder"
          )
        };
        const fileName = await vscode.window.showQuickPick(
          customFiles.map(file => {
            return file.fileName;
          }),
          options
        );
        // if not pick anyone, do nothing
        if (!fileName) {
          return;
        }
        const selected = customFiles.find(f => {
          return f.fileName === fileName;
        });
        if (selected && vscode.workspace.rootPath) {
          const downloadPath = FileService.ConcatPath(
            vscode.workspace.rootPath,
            selected.fileName
          );
          const done = await FileService.WriteFile(
            downloadPath,
            selected.content
          );
          if (done) {
            vscode.window.showInformationMessage(
              localize("cmd.otherOptions.downloadCustomFile.done", downloadPath)
            );
          }
        }
      },
      async () => {
        vscode.commands.executeCommand(
          "vscode.open",
          vscode.Uri.parse(
            "https://join.slack.com/t/codesettingssync/shared_invite/enQtNzQyODMzMzI5MDQ3LWNmZjVkZjE2YTg0MzY1Y2EyYzVmYThmNzg2YjZkNjhhZWY3ZTEzN2I3ZTAxMjkwNWU0ZjMyZGFhMjdiZDI3ODU"
          )
        );
      },
      async () => {
        vscode.commands.executeCommand(
          "vscode.open",
          vscode.Uri.parse(
            "https://github.com/shanalikhan/code-settings-sync/issues/new"
          )
        );
      },
      async () => {
        vscode.commands.executeCommand(
          "vscode.open",
          vscode.Uri.parse(
            "http://shanalikhan.github.io/2016/05/14/Visual-studio-code-sync-settings-release-notes.html"
          )
        );
      }
    ];

    try {
      await handlerMap[index]();
      if (settingChanged) {
        if (selectedItem === 1) {
          await state.commons.HandleStopWatching();
        }
        await state.commons
          .SaveSettings(setting)
          .then((added: boolean) => {
            if (added) {
              const callbackMap = {
                1: async () => {
                  return await vscode.commands.executeCommand(
                    "extension.updateSettings",
                    "publicGIST"
                  );
                },
                2: async () => {
                  return await vscode.window.showInformationMessage(
                    localize("cmd.otherOptions.warning.tokenNotRequire")
                  );
                },
                3: async () => {
                  const message = setting.forceDownload
                    ? "cmd.otherOptions.toggleForceDownload.on"
                    : "cmd.otherOptions.toggleForceDownload.off";
                  return vscode.window.showInformationMessage(
                    localize(message)
                  );
                },
                4: async () => {
                  const message = setting.forceUpload
                    ? "cmd.otherOptions.toggleForceUpload.on"
                    : "cmd.otherOptions.toggleForceUpload.off";
                  return vscode.window.showInformationMessage(
                    localize(message)
                  );
                },
                5: async () => {
                  const message = setting.autoUpload
                    ? "cmd.otherOptions.toggleAutoUpload.on"
                    : "cmd.otherOptions.toggleAutoUpload.off";
                  return vscode.window.showInformationMessage(
                    localize(message)
                  );
                },
                6: async () => {
                  const message = setting.autoDownload
                    ? "cmd.otherOptions.toggleAutoDownload.on"
                    : "cmd.otherOptions.toggleAutoDownload.off";
                  return vscode.window.showInformationMessage(
                    localize(message)
                  );
                },
                7: async () => {
                  const message = setting.quietSync
                    ? "cmd.otherOptions.quietSync.on"
                    : "cmd.otherOptions.quietSync.off";
                  return vscode.window.showInformationMessage(
                    localize(message)
                  );
                }
              };

              if (callbackMap[selectedItem]) {
                return callbackMap[selectedItem]();
              }
            } else {
              return vscode.window.showErrorMessage(
                localize("cmd.otherOptions.error.toggleFail")
              );
            }
          })
          .catch(err => {
            Commons.LogException(
              err,
              "Sync : Unable to toggle. Please open an issue.",
              true
            );
          });
      }
    } catch (err) {
      Commons.LogException(err, "Error", true);
      return;
    }
  }

  /**
   * Download flow of the Git repository backend: clone (or repair) the
   * repository, force-pull the configured branch and apply the files found
   * in the working tree.
   */
  private async downloadRepository(localSettings: LocalConfig): Promise<void> {
    const syncSetting = localSettings.extConfig;
    const customSettings = localSettings.customConfig;
    const subDirectory = syncSetting.gitSubDirectory || "";
    const branch = syncSetting.gitBranch || "master";
    const folder = state.environment.GIT_REPOSITORY_FOLDER;
    const git = new GitRepositoryService();

    vscode.window.setStatusBarMessage("").dispose();
    vscode.window.setStatusBarMessage(
      localize("cmd.downloadSettings.info.readdingRepository"),
      2000
    );

    await git.EnsureRepository(folder, {
      url: syncSetting.gitRepository,
      branch,
      token: customSettings.token
    });
    await git.ForcePull(folder, branch);

    const cloudSettingsFile = await git.ReadRepositoryFile(
      folder,
      subDirectory,
      state.environment.FILE_CLOUDSETTINGS_NAME
    );
    if (cloudSettingsFile && cloudSettingsFile.content !== "") {
      const cloudSettGist: object = JSON.parse(cloudSettingsFile.content);
      const cloudSett: CloudSettings = Object.assign(
        new CloudSettings(),
        cloudSettGist
      );

      const lastUploadStr: string = customSettings.lastUpload
        ? customSettings.lastUpload.toString()
        : "";
      const lastDownloadStr: string = customSettings.lastDownload
        ? customSettings.lastDownload.toString()
        : "";

      let upToDate: boolean = false;
      if (lastDownloadStr !== "") {
        upToDate =
          new Date(lastDownloadStr).getTime() ===
          new Date(cloudSett.lastUpload).getTime();
      }

      if (lastUploadStr !== "") {
        upToDate =
          upToDate ||
          new Date(lastUploadStr).getTime() ===
            new Date(cloudSett.lastUpload).getTime();
      }

      if (!syncSetting.forceDownload) {
        if (upToDate) {
          vscode.window.setStatusBarMessage("").dispose();
          vscode.window.setStatusBarMessage(
            localize("cmd.downloadSettings.info.gotLatestVersion"),
            5000
          );
          return;
        }
      }
      customSettings.lastDownload = cloudSett.lastUpload;
    }

    const files: { [gistName: string]: { content: string } } = {};
    const relativeFiles = await git.ListWorkingTreeFiles(folder, subDirectory);
    for (const relative of relativeFiles) {
      // ignore repository files that are not sync artifacts
      if (!this.IsSyncRepositoryPath(relative)) {
        continue;
      }
      const gistName = GitRepositoryPathUtil.SegmentsToGistName(
        relative.split("/")
      );
      const content = await FileService.ReadFile(
        path.join(folder, ...relative.split("/"))
      );
      files[gistName] = { content };
    }

    const updatedFiles: File[] = this.BuildUpdatedFiles(files, customSettings);

    const appliedExtensions = await this.ApplyUpdatedFiles(
      updatedFiles,
      customSettings,
      syncSetting,
      localSettings
    );

    await this.CompleteDownload(
      localSettings,
      customSettings,
      syncSetting,
      updatedFiles,
      appliedExtensions.addedExtensions,
      appliedExtensions.deletedExtensions
    );
  }

  /**
   * Collects every file that takes part in an upload: the extensions list,
   * the customized-sync files, the User folder contents (with pragma
   * processing) and the cloudSettings file. Shared by the Gist and the Git
   * repository upload flows.
   */
  private async CollectUploadFiles(
    syncSetting: ExtensionConfig,
    customSettings: CustomConfig,
    dateNow: Date
  ): Promise<ICollectedFiles> {
    const allSettingFiles: File[] = [];
    let uploadedExtensions: ExtensionInformation[] = [];
    const ignoredExtensions: ExtensionInformation[] = [];

    // var remoteList = ExtensionInformation.fromJSONList(file.content);
    // var deletedList = PluginService.GetDeletedExtensions(uploadedExtensions);
    if (syncSetting.syncExtensions) {
      uploadedExtensions = PluginService.CreateExtensionList();
      if (
        customSettings.ignoreExtensions &&
        customSettings.ignoreExtensions.length > 0
      ) {
        uploadedExtensions = uploadedExtensions.filter(extension => {
          if (customSettings.ignoreExtensions.includes(extension.name)) {
            ignoredExtensions.push(extension);
            return false;
          }
          return true;
        });
      }
      uploadedExtensions.sort((a, b) => a.name.localeCompare(b.name));
      const extensionFileName = state.environment.FILE_EXTENSION_NAME;
      const extensionFilePath = state.environment.FILE_EXTENSION;
      const extensionFileContent = JSON.stringify(
        uploadedExtensions,
        undefined,
        2
      );
      const extensionFile: File = new File(
        extensionFileName,
        extensionFileContent,
        extensionFilePath,
        extensionFileName
      );
      allSettingFiles.push(extensionFile);
    }

    const contentFiles = await FileService.ListFiles(
      state.environment.USER_FOLDER,
      customSettings
    );

    const customExist: boolean = await FileService.FileExists(
      state.environment.FILE_CUSTOMIZEDSETTINGS
    );
    if (customExist) {
      const customFileKeys: string[] = Object.keys(customSettings.customFiles);
      if (customFileKeys.length > 0) {
        for (const key of customFileKeys) {
          const val = customSettings.customFiles[key];
          const customFile: File = await FileService.GetCustomFile(val, key);
          if (customFile !== null) {
            allSettingFiles.push(customFile);
          }
        }
      }
    } else {
      Commons.LogException(null, state.commons.ERROR_MESSAGE, true);
      return null;
    }
    for (const snippetFile of contentFiles) {
      if (snippetFile.fileName !== state.environment.FILE_KEYBINDING_MAC) {
        if (snippetFile.content !== "") {
          if (snippetFile.fileName === state.environment.FILE_KEYBINDING_NAME) {
            snippetFile.gistName =
              state.environment.OsType === OsType.Mac &&
              !customSettings.universalKeybindings
                ? state.environment.FILE_KEYBINDING_MAC
                : state.environment.FILE_KEYBINDING_DEFAULT;
          }
          if (
            snippetFile.fileName === state.environment.FILE_SETTING_NAME ||
            snippetFile.fileName === state.environment.FILE_KEYBINDING_MAC ||
            snippetFile.fileName === state.environment.FILE_KEYBINDING_DEFAULT
          ) {
            try {
              const parsedContent = await PragmaUtil.processBeforeUpload(
                snippetFile.content
              );
              snippetFile.content = parsedContent;
            } catch (e) {
              Commons.LogException(null, e.message, true);
              console.error(e);
              return null;
            }
          }
          allSettingFiles.push(snippetFile);
        }
      }
    }

    const extProp = new CloudSettings();
    extProp.lastUpload = dateNow;
    const fileName: string = state.environment.FILE_CLOUDSETTINGS_NAME;
    const fileContent: string = JSON.stringify(extProp);
    const file: File = new File(fileName, fileContent, "", fileName);
    allSettingFiles.push(file);

    return {
      files: allSettingFiles,
      uploadedExtensions,
      ignoredExtensions
    };
  }

  /**
   * Upload flow of the Git repository backend: clone (or repair) the
   * repository, write the collected files into it, commit and push.
   */
  private async uploadRepository(localConfig: LocalConfig): Promise<void> {
    const syncSetting = localConfig.extConfig;
    const customSettings = localConfig.customConfig;
    const subDirectory = syncSetting.gitSubDirectory || "";
    const branch = syncSetting.gitBranch || "master";
    const folder = state.environment.GIT_REPOSITORY_FOLDER;
    const git = new GitRepositoryService();
    const dateNow = new Date();

    await state.commons.HandleStopWatching();

    vscode.window.setStatusBarMessage(
      localize("cmd.updateSettings.info.readding"),
      2000
    );

    const collected = await this.CollectUploadFiles(
      syncSetting,
      customSettings,
      dateNow
    );
    if (!collected) {
      return;
    }

    vscode.window.setStatusBarMessage(
      localize("cmd.updateSettings.info.updatingRepository"),
      3000
    );

    await git.EnsureRepository(folder, {
      url: syncSetting.gitRepository,
      branch,
      token: customSettings.token
    });

    // The repository might be newer than the last download on this machine.
    if (!syncSetting.forceUpload) {
      const cloudSettingsFile = await git.ReadRepositoryFile(
        folder,
        subDirectory,
        state.environment.FILE_CLOUDSETTINGS_NAME
      );
      if (cloudSettingsFile && cloudSettingsFile.content !== "") {
        try {
          const cloudSett: CloudSettings = Object.assign(
            new CloudSettings(),
            JSON.parse(cloudSettingsFile.content)
          );
          const repositoryNewer =
            cloudSett.lastUpload &&
            customSettings.lastDownload &&
            new Date(cloudSett.lastUpload) >
              new Date(customSettings.lastDownload);
          if (repositoryNewer) {
            const message = await vscode.window.showInformationMessage(
              localize("common.prompt.repositoryNewer"),
              localize("common.button.yes"),
              localize("common.button.no")
            );
            if (message !== localize("common.button.yes")) {
              vscode.window.setStatusBarMessage(
                localize("cmd.updateSettings.info.uploadCanceled"),
                3000
              );
              return;
            }
          }
        } catch (err) {
          // cloudSettings unreadable - continue with the upload.
          console.error(err);
        }
      }
    }

    for (const file of collected.files) {
      await git.WriteRepositoryFile(folder, subDirectory, file);
    }

    // Remove sync files that were deleted locally since the last upload.
    // Files that do not look like sync artifacts (README.md, .gitignore,
    // ...) belong to the repository itself and are kept.
    const expectedPaths = collected.files.map(file =>
      GitRepositoryPathUtil.GistNameToRelativePath(subDirectory, file.gistName)
    );
    const subDirectoryPrefix = subDirectory === "" ? "" : subDirectory + "/";
    const trackedFiles = await git.ListTrackedFiles(folder);
    for (const trackedFile of trackedFiles) {
      if (expectedPaths.indexOf(trackedFile) > -1) {
        continue;
      }
      if (
        subDirectoryPrefix !== "" &&
        trackedFile.indexOf(subDirectoryPrefix) !== 0
      ) {
        continue;
      }
      if (!this.IsSyncRepositoryPath(trackedFile)) {
        continue;
      }
      await fs.remove(path.join(folder, ...trackedFile.split("/")));
    }

    const committed = await git.StageAndCommit(
      folder,
      `Sync settings from ${os.hostname()} (${dateNow.toISOString()})`
    );

    if (!committed) {
      if (!syncSetting.forceUpload) {
        vscode.window.setStatusBarMessage(
          localize("cmd.updateSettings.info.gotLatestVersion"),
          5000
        );
        await state.commons.HandleStartWatching();
        return;
      }
      // Forced upload: still push in case the local commits were never
      // pushed (e.g. the machine was offline during the last upload).
    }

    try {
      await git.Push(folder, branch);
    } catch (err) {
      if (GitErrorUtil.Type(err) === GitErrorType.NonFastForward) {
        Commons.LogException(
          err,
          localize("common.error.gitNonFastForward"),
          true
        );
        return;
      }
      throw err;
    }

    customSettings.lastUpload = dateNow;
    customSettings.lastDownload = dateNow;
    await state.commons.SaveSettings(syncSetting);
    await state.commons.SetCustomSettings(customSettings);

    if (!syncSetting.quietSync) {
      state.commons.ShowSummaryOutput(
        true,
        collected.files,
        null,
        collected.uploadedExtensions,
        collected.ignoredExtensions,
        localConfig
      );
      vscode.window.setStatusBarMessage("").dispose();
    } else {
      vscode.window.setStatusBarMessage("").dispose();
      vscode.window.setStatusBarMessage(
        localize("cmd.updateSettings.info.uploadingSuccess"),
        5000
      );
    }
    if (syncSetting.autoUpload) {
      await state.commons.HandleStartWatching();
    }
  }

  /**
   * Turns a map of `{ gistName: { content } }` (gist API response or git
   * repository working tree) into the list of `File`s that should be
   * written locally, applying the customized-sync and OS-specific
   * keybindings rules. Shared by the Gist and repository download flows.
   */
  private BuildUpdatedFiles(
    files: { [gistName: string]: { content: string } },
    customSettings: CustomConfig
  ): File[] {
    const updatedFiles: File[] = [];
    const keys = Object.keys(files);

    keys.forEach(gistName => {
      if (files[gistName]) {
        if (files[gistName].content) {
          const prefix = FileService.CUSTOMIZED_SYNC_PREFIX;
          if (gistName.indexOf(prefix) > -1) {
            const fileName = gistName.split(prefix).join(""); // |customized_sync|.htmlhintrc => .htmlhintrc
            if (!(fileName in customSettings.customFiles)) {
              // syncLocalSettings.json > customFiles doesn't have key
              return;
            }
            const f: File = new File(
              fileName,
              files[gistName].content,
              customSettings.customFiles[fileName],
              gistName
            );
            updatedFiles.push(f);
          } else if (gistName.indexOf(".") > -1) {
            if (customSettings.universalKeybindings) {
              if (gistName === state.environment.FILE_KEYBINDING_MAC) {
                return;
              }
            } else {
              if (
                state.environment.OsType === OsType.Mac &&
                gistName === state.environment.FILE_KEYBINDING_DEFAULT
              ) {
                return;
              }
              if (
                state.environment.OsType !== OsType.Mac &&
                gistName === state.environment.FILE_KEYBINDING_MAC
              ) {
                return;
              }
            }
            const f: File = new File(
              gistName,
              files[gistName].content,
              null,
              gistName
            );
            updatedFiles.push(f);
          }
        }
      } else {
        console.log(gistName + " key in response is empty.");
      }
    });

    return updatedFiles;
  }

  /**
   * Applies the downloaded files: installs/removes extensions and writes the
   * remaining files into the User folder (with pragma processing for
   * settings and keybindings). Shared by the Gist and repository download
   * flows.
   */
  private async ApplyUpdatedFiles(
    updatedFiles: File[],
    customSettings: CustomConfig,
    syncSetting: ExtensionConfig,
    localSettings: LocalConfig
  ): Promise<{
    addedExtensions: ExtensionInformation[];
    deletedExtensions: ExtensionInformation[];
  }> {
    let addedExtensions: ExtensionInformation[] = [];
    let deletedExtensions: ExtensionInformation[] = [];
    const ignoredExtensions: string[] =
      customSettings.ignoreExtensions || new Array<string>();
    const actionList: Array<Promise<void | boolean>> = [];

    for (const file of updatedFiles) {
      let writeFile: boolean = false;
      let content: string = file.content;

      if (content !== "") {
        if (file.gistName === state.environment.FILE_EXTENSION_NAME) {
          if (syncSetting.syncExtensions) {
            if (syncSetting.removeExtensions) {
              try {
                deletedExtensions = await PluginService.DeleteExtensions(
                  content,
                  ignoredExtensions
                );
              } catch (err) {
                vscode.window.showErrorMessage(
                  localize("cmd.downloadSettings.error.removeExtFail")
                );
                throw new Error(err);
              }
            }

            try {
              if (!syncSetting.quietSync) {
                Commons.outputChannel = vscode.window.createOutputChannel(
                  "Code Settings Sync"
                );
                Commons.outputChannel.clear();
                Commons.outputChannel.appendLine(
                  `Realtime Extension Download Summary`
                );
                Commons.outputChannel.appendLine(`--------------------`);
                Commons.outputChannel.show();
              }

              addedExtensions = await PluginService.InstallExtensions(
                content,
                ignoredExtensions,
                (message: string, dispose: boolean) => {
                  if (!syncSetting.quietSync) {
                    Commons.outputChannel.appendLine(message);
                  } else {
                    console.log(message);
                    if (dispose) {
                      vscode.window.setStatusBarMessage(
                        "Sync : " + message,
                        3000
                      );
                    }
                  }
                }
              );
            } catch (err) {
              throw new Error(err);
            }
          }
        } else {
          writeFile = true;
          if (
            file.gistName === state.environment.FILE_KEYBINDING_DEFAULT ||
            file.gistName === state.environment.FILE_KEYBINDING_MAC
          ) {
            let test: string = "";
            state.environment.OsType === OsType.Mac &&
            !customSettings.universalKeybindings
              ? (test = state.environment.FILE_KEYBINDING_MAC)
              : (test = state.environment.FILE_KEYBINDING_DEFAULT);
            if (file.gistName !== test) {
              writeFile = false;
            }
          }
          if (writeFile) {
            if (file.gistName === state.environment.FILE_KEYBINDING_MAC) {
              file.fileName = state.environment.FILE_KEYBINDING_DEFAULT;
            }
            let filePath: string = "";
            if (file.filePath !== null) {
              filePath = await FileService.CreateCustomDirTree(file.filePath);
            } else {
              filePath = await FileService.CreateDirTree(
                state.environment.USER_FOLDER,
                file.fileName
              );
            }

            if (
              file.gistName === state.environment.FILE_SETTING_NAME ||
              file.gistName === state.environment.FILE_KEYBINDING_MAC ||
              file.gistName === state.environment.FILE_KEYBINDING_DEFAULT
            ) {
              const fileExists = await FileService.FileExists(filePath);

              if (fileExists) {
                const localContent = await FileService.ReadFile(filePath);
                content = PragmaUtil.processBeforeWrite(
                  localContent,
                  content,
                  state.environment.OsType,
                  localSettings.customConfig.hostName
                );
              }
            }

            actionList.push(
              FileService.WriteFile(filePath, content)
                .then(() => {
                  // TODO : add Name attribute in File and show information message here with name , when required.
                })
                .catch(err => {
                  Commons.LogException(err, state.commons.ERROR_MESSAGE, true);
                  return;
                })
            );
          }
        }
      }
    }

    await Promise.all(actionList);

    return { addedExtensions, deletedExtensions };
  }

  /**
   * Finishes a download: persists the settings and shows the summary page.
   * Shared by the Gist and repository download flows.
   */
  private async CompleteDownload(
    localSettings: LocalConfig,
    customSettings: CustomConfig,
    syncSetting: ExtensionConfig,
    updatedFiles: File[],
    addedExtensions: ExtensionInformation[],
    deletedExtensions: ExtensionInformation[]
  ): Promise<void> {
    const settingsUpdated = await state.commons.SaveSettings(syncSetting);
    const customSettingsUpdated = await state.commons.SetCustomSettings(
      customSettings
    );
    if (settingsUpdated && customSettingsUpdated) {
      if (!syncSetting.quietSync) {
        state.commons.ShowSummaryOutput(
          false,
          updatedFiles,
          deletedExtensions,
          addedExtensions,
          null,
          localSettings
        );
        if (deletedExtensions.length > 0 || addedExtensions.length > 0) {
          const message = await vscode.window.showInformationMessage(
            localize("common.prompt.restartCode"),
            "Yes"
          );
          if (message === "Yes") {
            vscode.commands.executeCommand("workbench.action.reloadWindow");
          }
        }
        vscode.window.setStatusBarMessage("").dispose();
      } else {
        vscode.window.setStatusBarMessage("").dispose();
        vscode.window.setStatusBarMessage(
          localize("cmd.downloadSettings.info.downloaded"),
          5000
        );
      }
      if (syncSetting.autoUpload) {
        await state.commons.HandleStartWatching();
      }
    } else {
      vscode.window.showErrorMessage(
        localize("cmd.downloadSettings.error.unableSave")
      );
    }
  }

  /**
   * True when a repository-relative path holds a sync artifact. Repository
   * files that are not sync artifacts (README.md, .gitignore, ...) are
   * ignored by both repository flows.
   */
  private IsSyncRepositoryPath(relativePath: string): boolean {
    return GitRepositoryPathUtil.IsSyncPath(
      relativePath.split("/"),
      "snippets",
      [
        state.environment.FILE_SETTING_NAME,
        state.environment.FILE_KEYBINDING_NAME,
        state.environment.FILE_KEYBINDING_MAC,
        state.environment.FILE_EXTENSION_NAME,
        state.environment.FILE_LOCALE_NAME,
        state.environment.FILE_CLOUDSETTINGS_NAME
      ]
    );
  }

  /**
   * Logs a git failure with a message that describes the error type
   * (authentication, repository not found, non-fast-forward, ...).
   */
  private LogGitException(error: any): void {
    const key = GitErrorUtil.MessageKey(error);
    Commons.LogException(
      error,
      key === "common.error.message"
        ? state.commons.ERROR_MESSAGE
        : localize(key),
      true
    );
  }

  private async getCustomFilesFromGist(
    customSettings: CustomConfig,
    syncSetting: ExtensionConfig
  ): Promise<File[]> {
    const github = new GitHubService(
      customSettings.token,
      customSettings.githubEnterpriseUrl
    );
    const res = await github.ReadGist(syncSetting.gist);
    if (!res) {
      return [];
    }
    const keys = Object.keys(res.data.files);
    const customFiles: File[] = [];
    keys.forEach(gistName => {
      if (res.data.files[gistName]) {
        if (res.data.files[gistName].content) {
          const prefix = FileService.CUSTOMIZED_SYNC_PREFIX;
          if (gistName.indexOf(prefix) > -1) {
            const fileName = gistName.split(prefix).join(""); // |customized_sync|.htmlhintrc => .htmlhintrc
            const f: File = new File(
              fileName,
              res.data.files[gistName].content,
              fileName in customSettings.customFiles
                ? customSettings.customFiles[fileName]
                : null,
              gistName
            );
            customFiles.push(f);
          }
        }
      }
    });
    return customFiles;
  }
}
