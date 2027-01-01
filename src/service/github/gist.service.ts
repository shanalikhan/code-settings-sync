import * as vscode from "vscode";

import Commons from "../../commons";
import localize from "../../localize";
import { LocalConfig } from "../../models/localConfig.model";
import { SyncServiceBase } from "../syncServiceBase";
import { GitHubService } from "./github.service";

export class GistService extends SyncServiceBase {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public async Import(_optArgument?: any[]): Promise<void> {
    const localSettings: LocalConfig = await this.state.commons.InitalizeSettings();

    if (
      localSettings.customConfig.githubSettings.gistSettings.downloadPublicGist
        ? !localSettings.extConfig.gist
        : !localSettings.customConfig.githubSettings.token ||
          !localSettings.extConfig.gist
    ) {
      this.state.commons.webviewService.OpenLandingPage(
        "extension.downloadSettings"
      );
      return;
    }

    await this.state.watcher.HandleStopWatching();

    try {
      await this.StartDownload(localSettings);
    } catch (err) {
      Commons.LogException(err, this.state.commons.ERROR_MESSAGE, true);
      return;
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public IsConfigured(_optArgument?: any[]): Promise<boolean> {
    throw new Error("Method not implemented.");
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public Reset(_optArgument?: any[]): Promise<void> {
    throw new Error("Method not implemented.");
  }
  public async Export(optArgument?: any[]): Promise<void> {
    const localConfig = await this.state.commons.InitalizeSettings();
    if (!localConfig.customConfig.githubSettings.token) {
      this.state.commons.webviewService.OpenLandingPage(
        "extension.updateSettings"
      );
      return;
    }
    const dateNow = new Date();
    await this.state.watcher.HandleStopWatching();
    try {
      localConfig.publicGist = false;
      if (optArgument && optArgument[0] === "publicGIST") {
        localConfig.publicGist = true;
      }
      const syncSetting = localConfig.extConfig;
      const customSettings = localConfig.customConfig;

      vscode.window.setStatusBarMessage(
        localize("cmd.updateSettings.info.uploading"),
        2000
      );
      if (customSettings.githubSettings.gistSettings.downloadPublicGist) {
        if (
          customSettings.githubSettings.token == null ||
          customSettings.githubSettings.token === ""
        ) {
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

      const github = new GitHubService(
        customSettings.githubSettings.token,
        customSettings.githubSettings.enterpriseUrl
      );

      const collected = await this.CollectSettingFiles(
        syncSetting,
        customSettings,
        dateNow
      );
      if (!collected) {
        return;
      }
      const allSettingFiles = collected.allSettingFiles;

      let completed = false;
      let newGIST = false;
      try {
        if (syncSetting.gist == null || syncSetting.gist === "") {
          if (customSettings.githubSettings.gistSettings.askGistDescription) {
            customSettings.githubSettings.gistSettings.gistDescription = await this.state.commons.AskGistDescription();
          }
          newGIST = true;
          const gistID = await github.CreateEmptyGIST(
            localConfig.publicGist,
            customSettings.githubSettings.gistSettings.gistDescription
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
            customSettings.githubSettings.gistSettings.lastDownload
          );
          if (!customSettings.githubSettings.gistSettings.lastDownload) {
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
        Commons.LogException(err, this.state.commons.ERROR_MESSAGE, true);
        return;
      }
      if (completed) {
        const infoMessages: string[] = [];
        if (newGIST) {
          infoMessages.push(
            localize("cmd.updateSettings.info.uploadingDone", syncSetting.gist)
          );
        }
        if (optArgument && optArgument[0] === "publicGIST") {
          infoMessages.push(localize("cmd.updateSettings.info.shareGist"));
        }
        await this.FinishUpload(
          localConfig,
          collected,
          dateNow,
          customSettings.githubSettings.gistSettings,
          infoMessages
        );
      }
    } catch (error) {
      Commons.LogException(error, this.state.commons.ERROR_MESSAGE, true);
      return;
    }
  }

  protected async StartDownload(localSettings: LocalConfig) {
    const {
      extConfig: syncSetting,
      customConfig: customSettings
    } = localSettings;
    const github = new GitHubService(
      customSettings.githubSettings.token,
      customSettings.githubSettings.enterpriseUrl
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

    const remoteFiles: Record<string, string> = {};
    Object.keys(res.data.files).forEach(gistName => {
      const remoteFile = res.data.files[gistName];
      if (remoteFile) {
        if (remoteFile.content) {
          remoteFiles[gistName] = remoteFile.content;
        }
      } else {
        console.log(gistName + " key in response is empty.");
      }
    });

    const cloudSettingsContent =
      remoteFiles[this.state.environment.FILE_CLOUDSETTINGS_NAME];
    if (cloudSettingsContent) {
      const freshness = this.IsRemoteUpToDate(
        cloudSettingsContent,
        customSettings.githubSettings.gistSettings,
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
      customSettings.githubSettings.gistSettings.lastDownload =
        freshness.remoteLastUpload;
    }

    const updatedFiles = this.BuildUpdatedFiles(customSettings, remoteFiles);
    const applied = await this.ApplyUpdatedFiles(localSettings, updatedFiles);
    await this.FinishDownload(localSettings, applied);
  }
}
