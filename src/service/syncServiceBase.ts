import * as vscode from "vscode";

import Commons from "../commons";
import { OsType } from "../enums/osType.enum";
import localize from "../localize";
import { CloudSettings } from "../models/cloudSettings.model";
import { CustomConfig } from "../models/customConfig.model";
import { ExtensionConfig } from "../models/extensionConfig.model";
import { ISyncService } from "../models/ISyncService.model";
import { LocalConfig } from "../models/localConfig.model";
import { IExtensionState } from "../models/state.model";
import PragmaUtil from "../pragmaUtil";
import { File, FileService } from "./file.service";
import {
  ExtensionInformation,
  InstalledExtensionsSummary,
  PluginService
} from "./plugin.service";

/**
 * Holds the last upload/download timestamps. Both the GitHub gist
 * settings and the git repository settings carry these fields, so
 * the shared sync pipeline works against either holder.
 */
export interface ISyncTimestamps {
  lastUpload: Date;
  lastDownload: Date;
}

export interface ICollectedFiles {
  allSettingFiles: File[];
  uploadedExtensions: ExtensionInformation[];
  ignoredExtensions: ExtensionInformation[];
}

export interface IAppliedFiles {
  updatedFiles: File[];
  deletedExtensions: ExtensionInformation[];
  extensionsInstallSummary: InstalledExtensionsSummary;
}

/**
 * Storage-agnostic part of the sync pipeline, shared by the GitHub
 * gist service and the git repository service. GistService and
 * GitRepositoryService only implement the transport specific parts
 * (create/read/update a gist, clone/fetch/push a repository) and
 * delegate collection, application and completion to this base.
 */
export abstract class SyncServiceBase implements ISyncService {
  constructor(protected state: IExtensionState) {}

  public abstract Export(optArgument?: any[]): Promise<void>;
  public abstract Import(optArgument?: any[]): Promise<void>;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public abstract IsConfigured(_optArgument?: any[]): Promise<boolean>;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public abstract Reset(_optArgument?: any[]): Promise<void>;

  /**
   * Collects every local file that belongs into the sync container:
   * the extension list, all supported files below the user folder,
   * the registered custom files and the cloud settings marker.
   * Returns null when the upload has to be aborted (already logged).
   */
  protected async CollectSettingFiles(
    syncSetting: ExtensionConfig,
    customSettings: CustomConfig,
    dateNow: Date
  ): Promise<ICollectedFiles | null> {
    const allSettingFiles: File[] = [];
    let uploadedExtensions: ExtensionInformation[] = [];
    const ignoredExtensions: ExtensionInformation[] = [];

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
      const extensionFileName = this.state.environment.FILE_EXTENSION_NAME;
      const extensionFilePath = this.state.environment.FILE_EXTENSION;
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
      this.state.environment.USER_FOLDER,
      customSettings
    );
    const customExist: boolean = await FileService.FileExists(
      this.state.environment.FILE_CUSTOMIZEDSETTINGS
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
      Commons.LogException(null, this.state.commons.ERROR_MESSAGE, true);
      return null;
    }
    for (const snippetFile of contentFiles) {
      if (snippetFile.fileName !== this.state.environment.FILE_KEYBINDING_MAC) {
        if (snippetFile.content !== "") {
          if (
            snippetFile.fileName === this.state.environment.FILE_KEYBINDING_NAME
          ) {
            snippetFile.gistName =
              this.state.environment.OsType === OsType.Mac &&
              !customSettings.universalKeybindings
                ? this.state.environment.FILE_KEYBINDING_MAC
                : this.state.environment.FILE_KEYBINDING_DEFAULT;
          }
          if (
            snippetFile.fileName === this.state.environment.FILE_SETTING_NAME ||
            snippetFile.fileName ===
              this.state.environment.FILE_KEYBINDING_MAC ||
            snippetFile.fileName ===
              this.state.environment.FILE_KEYBINDING_DEFAULT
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
    const fileName: string = this.state.environment.FILE_CLOUDSETTINGS_NAME;
    const fileContent: string = JSON.stringify(extProp);
    const file: File = new File(fileName, fileContent, "", fileName);
    allSettingFiles.push(file);

    if (syncSetting.sortAlphabetically) {
      try {
        for (const settingFile of allSettingFiles) {
          const content = await FileService.ReadFile(settingFile.fileName);
          const jsonFile = JSON.parse(content);
          const sortedJSONFile = {};
          const sortedData = Object.keys(content).sort();

          sortedData.forEach(data => {
            sortedJSONFile[data] = jsonFile[data];
          });
          await FileService.WriteFile(
            settingFile.fileName,
            JSON.stringify(sortedJSONFile)
          );
        }
      } catch (err) {
        Commons.LogException(err, this.state.commons.ERROR_MESSAGE, true);
        return null;
      }
    }

    return {
      allSettingFiles,
      uploadedExtensions,
      ignoredExtensions
    };
  }

  /**
   * Compares the remote cloud settings timestamp against the local
   * last upload/download timestamps to decide whether the local
   * settings are already up to date.
   */
  protected IsRemoteUpToDate(
    cloudSettingsContent: string,
    timestamps: ISyncTimestamps,
    forceDownload: boolean
  ): { upToDate: boolean; remoteLastUpload: Date } | null {
    const cloudSettGist: Record<string, unknown> = JSON.parse(
      cloudSettingsContent
    );
    const cloudSett: CloudSettings = Object.assign(
      new CloudSettings(),
      cloudSettGist
    );

    const lastUploadStr: string = timestamps.lastUpload
      ? timestamps.lastUpload.toString()
      : "";
    const lastDownloadStr: string = timestamps.lastDownload
      ? timestamps.lastDownload.toString()
      : "";

    let upToDate = false;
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

    if (!forceDownload && upToDate) {
      return { upToDate: true, remoteLastUpload: cloudSett.lastUpload };
    }
    return { upToDate: false, remoteLastUpload: cloudSett.lastUpload };
  }

  /**
   * Maps remote container entries (name => content) onto local files,
   * applying the customized-sync and keybinding platform rules.
   */
  protected BuildUpdatedFiles(
    customSettings: CustomConfig,
    remoteFiles: Record<string, string>
  ): File[] {
    const updatedFiles: File[] = [];

    Object.keys(remoteFiles).forEach(gistName => {
      const content = remoteFiles[gistName];
      if (content) {
        const prefix = FileService.CUSTOMIZED_SYNC_PREFIX;
        if (gistName.indexOf(prefix) > -1) {
          const fileName = gistName.split(prefix).join(""); // |customized_sync|.htmlhintrc => .htmlhintrc
          if (!(fileName in customSettings.customFiles)) {
            // syncLocalSettings.json > customFiles doesn't have key
            return;
          }
          const f: File = new File(
            fileName,
            content,
            customSettings.customFiles[fileName],
            gistName
          );
          updatedFiles.push(f);
        } else if (gistName.indexOf(".") > -1) {
          if (customSettings.universalKeybindings) {
            if (gistName === this.state.environment.FILE_KEYBINDING_MAC) {
              return;
            }
          } else {
            if (
              this.state.environment.OsType === OsType.Mac &&
              gistName === this.state.environment.FILE_KEYBINDING_DEFAULT
            ) {
              return;
            }
            if (
              this.state.environment.OsType !== OsType.Mac &&
              gistName === this.state.environment.FILE_KEYBINDING_MAC
            ) {
              return;
            }
          }
          const f: File = new File(gistName, content, null, gistName);
          updatedFiles.push(f);
        }
      } else {
        console.log(gistName + " key in response is empty.");
      }
    });

    return updatedFiles;
  }

  /**
   * Applies the built file list to the user folder: installs/removes
   * extensions when required and writes every other file through the
   * pragma util so machine specific content survives.
   */
  protected async ApplyUpdatedFiles(
    localSettings: LocalConfig,
    updatedFiles: File[]
  ): Promise<IAppliedFiles> {
    const {
      extConfig: syncSetting,
      customConfig: customSettings
    } = localSettings;

    let extensionsInstallSummary: InstalledExtensionsSummary;
    let deletedExtensions: ExtensionInformation[] = [];
    const ignoredExtensions: string[] =
      customSettings.ignoreExtensions || new Array<string>();
    const actionList: Array<Promise<void | boolean>> = [];

    for (const file of updatedFiles) {
      let writeFile = false;
      let content: string = file.content;

      if (content !== "") {
        if (file.gistName === this.state.environment.FILE_EXTENSION_NAME) {
          if (syncSetting.syncExtensions) {
            if (syncSetting.removeExtensions) {
              try {
                deletedExtensions = await PluginService.DeleteExtensions(
                  content,
                  ignoredExtensions
                );
              } catch (err) {
                void vscode.window.showErrorMessage(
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

              extensionsInstallSummary = await PluginService.InstallExtensions(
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
            file.gistName === this.state.environment.FILE_KEYBINDING_DEFAULT ||
            file.gistName === this.state.environment.FILE_KEYBINDING_MAC
          ) {
            let test = "";
            this.state.environment.OsType === OsType.Mac &&
            !customSettings.universalKeybindings
              ? (test = this.state.environment.FILE_KEYBINDING_MAC)
              : (test = this.state.environment.FILE_KEYBINDING_DEFAULT);
            if (file.gistName !== test) {
              writeFile = false;
            }
          }
          if (writeFile) {
            if (file.gistName === this.state.environment.FILE_KEYBINDING_MAC) {
              file.fileName = this.state.environment.FILE_KEYBINDING_DEFAULT;
            }
            let filePath = "";
            if (file.filePath !== null) {
              filePath = await FileService.CreateCustomDirTree(file.filePath);
            } else {
              filePath = await FileService.CreateDirTree(
                this.state.environment.USER_FOLDER,
                file.fileName
              );
            }

            if (
              file.gistName === this.state.environment.FILE_SETTING_NAME ||
              file.gistName === this.state.environment.FILE_KEYBINDING_MAC ||
              file.gistName === this.state.environment.FILE_KEYBINDING_DEFAULT
            ) {
              const fileExists = await FileService.FileExists(filePath);

              if (fileExists) {
                const localContent = await FileService.ReadFile(filePath);
                content = PragmaUtil.processBeforeWrite(
                  localContent,
                  content,
                  this.state.environment.OsType,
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
                  Commons.LogException(
                    err,
                    this.state.commons.ERROR_MESSAGE,
                    true
                  );
                  return;
                })
            );
          }
        }
      }
    }

    await Promise.all(actionList);

    return {
      updatedFiles,
      deletedExtensions,
      extensionsInstallSummary
    };
  }

  /**
   * Persists the settings touched during an upload, reports the
   * summary and resumes the auto upload watcher.
   */
  protected async FinishUpload(
    localConfig: LocalConfig,
    collected: ICollectedFiles,
    dateNow: Date,
    timestamps: ISyncTimestamps,
    infoMessages: string[]
  ): Promise<void> {
    const syncSetting = localConfig.extConfig;
    const customSettings = localConfig.customConfig;
    try {
      timestamps.lastUpload = dateNow;
      timestamps.lastDownload = dateNow;
      await this.state.commons.SaveSettings(syncSetting);
      await this.state.commons.SetCustomSettings(customSettings);
      for (const message of infoMessages) {
        void vscode.window.showInformationMessage(message);
      }
      if (!syncSetting.quietSync) {
        this.state.commons.ShowSummaryOutput(
          true,
          collected.allSettingFiles,
          null,
          {
            addedExtensions: collected.uploadedExtensions,
            failedExtensions: []
          },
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
        await this.state.watcher.HandleStartWatching();
      }
    } catch (err) {
      Commons.LogException(err, this.state.commons.ERROR_MESSAGE, true);
    }
  }

  /**
   * Persists the settings touched during a download, reports the
   * summary, offers a window restart when extensions changed and
   * resumes the auto upload watcher.
   */
  protected async FinishDownload(
    localSettings: LocalConfig,
    applied: IAppliedFiles
  ): Promise<void> {
    const syncSetting = localSettings.extConfig;
    const customSettings = localSettings.customConfig;

    const settingsUpdated = await this.state.commons.SaveSettings(syncSetting);
    const customSettingsUpdated = await this.state.commons.SetCustomSettings(
      customSettings
    );
    if (settingsUpdated && customSettingsUpdated) {
      if (!syncSetting.quietSync) {
        this.state.commons.ShowSummaryOutput(
          false,
          applied.updatedFiles,
          applied.deletedExtensions,
          applied.extensionsInstallSummary,
          null,
          localSettings
        );
        if (
          applied.deletedExtensions.length > 0 ||
          applied.extensionsInstallSummary.addedExtensions.length > 0
        ) {
          const message = await vscode.window.showInformationMessage(
            localize("common.prompt.restartCode"),
            "Yes"
          );
          if (message === "Yes") {
            void vscode.commands.executeCommand(
              "workbench.action.reloadWindow"
            );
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
        await this.state.watcher.HandleStartWatching();
      }
    } else {
      void vscode.window.showErrorMessage(
        localize("cmd.downloadSettings.error.unableSave")
      );
    }
  }
}
