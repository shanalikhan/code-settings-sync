"use strict";
import * as vscode from "vscode";
import {
  ExtensionInformation,
  ExtensionMetadata
} from "../models/extensionInformation.model";
import { state } from "../state";
import { ExtensionStateService } from "./extensionState.service";

export { ExtensionInformation, ExtensionMetadata };

export class InstalledExtensionsSummary {
  constructor(
    public addedExtensions: ExtensionInformation[] = [],
    public failedExtensions: ExtensionInformation[] = [],
    public disabledExtensions: ExtensionInformation[] = [],
    public enabledExtensions: ExtensionInformation[] = [],
    public failedExtensionStateChanges: ExtensionInformation[] = []
  ) {}
}

export class PluginService {
  public static GetMissingExtensions(
    remoteExt: string,
    ignoredExtensions: string[]
  ) {
    const remoteList = ExtensionInformation.fromJSONList(remoteExt);
    const localList = this.CreateExtensionList();
    return ExtensionStateService.GetMissingExtensions(
      remoteList,
      localList,
      ignoredExtensions
    );
  }

  public static GetDeletedExtensions(
    remoteExtensions: ExtensionInformation[],
    ignoredExtensions: string[]
  ) {
    const localExtensions = this.CreateExtensionList();
    return ExtensionStateService.GetDeletedExtensions(
      remoteExtensions,
      localExtensions,
      ignoredExtensions
    );
  }

  public static CreateExtensionList() {
    const apiExtensions = vscode.extensions.all
      .filter(ext => !ext.packageJSON.isBuiltin)
      .map(ext =>
        ExtensionStateService.CreateExtensionFromPackageJSON(
          ext.packageJSON,
          false
        )
      );

    const extensionFolder =
      state && state.environment ? state.environment.EXTENSION_FOLDER : null;
    return ExtensionStateService.MergeFromExtensionFolder(
      apiExtensions,
      extensionFolder
    );
  }

  public static async DeleteExtension(
    extension: ExtensionInformation
  ): Promise<boolean> {
    try {
      await vscode.commands.executeCommand(
        "workbench.extensions.uninstallExtension",
        `${extension.publisher}.${extension.name}`
      );
      return true;
    } catch (err) {
      throw new Error(err);
    }
  }

  public static async DeleteExtensions(
    extensionsJson: string,
    ignoredExtensions: string[]
  ): Promise<ExtensionInformation[]> {
    const remoteExtensions = ExtensionInformation.fromJSONList(extensionsJson);
    const toDelete = PluginService.GetDeletedExtensions(
      remoteExtensions,
      ignoredExtensions
    );

    return Promise.all(
      toDelete.map(async selectedExtension => {
        try {
          await PluginService.DeleteExtension(selectedExtension);
          return selectedExtension;
        } catch (err) {
          throw new Error(
            // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
            `Sync : Unable to delete extension ${selectedExtension.name} ${selectedExtension.version}: ${err}`
          );
        }
      })
    );
  }

  public static async InstallExtensions(
    extensions: string,
    ignoredExtensions: string[],
    notificationCallBack: (...data: any[]) => void
  ): Promise<InstalledExtensionsSummary> {
    const remoteExtensions = ExtensionInformation.fromJSONList(extensions);
    const localExtensions = PluginService.CreateExtensionList();
    const missingExtensions = ExtensionStateService.GetMissingExtensions(
      remoteExtensions,
      localExtensions,
      ignoredExtensions
    );
    let extensionSummary = new InstalledExtensionsSummary();

    if (missingExtensions.length === 0) {
      notificationCallBack("Sync : No Extensions needs to be installed.");
    } else {
      extensionSummary = await PluginService.InstallWithAPI(
        missingExtensions,
        notificationCallBack
      );
    }

    await PluginService.ApplyExtensionStates(
      remoteExtensions,
      localExtensions,
      ignoredExtensions,
      extensionSummary
    );
    return extensionSummary;
  }

  private static async ApplyExtensionStates(
    remoteExtensions: ExtensionInformation[],
    localExtensions: ExtensionInformation[],
    ignoredExtensions: string[],
    summary: InstalledExtensionsSummary
  ): Promise<void> {
    const failedInstallIds = summary.failedExtensions.map(ext =>
      ExtensionStateService.GetExtensionFullName(ext)
    );
    const changes = ExtensionStateService.GetStateChanges(
      remoteExtensions,
      localExtensions,
      ignoredExtensions,
      failedInstallIds
    );
    const commands = await vscode.commands.getCommands();

    for (const extension of changes.toDisable) {
      const id = `${extension.publisher}.${extension.name}`;
      try {
        const command = "workbench.extensions.disableExtension";
        if (!commands.includes(command)) {
          throw new Error(`VS Code command unavailable: ${command}`);
        }
        await vscode.commands.executeCommand(command, id);
        summary.disabledExtensions.push(extension);
      } catch (err) {
        summary.failedExtensionStateChanges.push(extension);
        console.error(
          `Sync : Unable to disable extension ${id}: ${String(err)}`
        );
      }
    }

    for (const extension of changes.toEnable) {
      const id = `${extension.publisher}.${extension.name}`;
      try {
        const command = "workbench.extensions.enableExtension";
        if (!commands.includes(command)) {
          throw new Error(`VS Code command unavailable: ${command}`);
        }
        await vscode.commands.executeCommand(command, id);
        summary.enabledExtensions.push(extension);
      } catch (err) {
        summary.failedExtensionStateChanges.push(extension);
        console.error(
          `Sync : Unable to enable extension ${id}: ${String(err)}`
        );
      }
    }
  }

  public static async InstallWithAPI(
    missingExtensions: ExtensionInformation[],
    notificationCallBack: (...data: any[]) => void
  ): Promise<InstalledExtensionsSummary> {
    const addedExtensions: ExtensionInformation[] = [];
    const failedExtensions: ExtensionInformation[] = [];
    const missingExtensionsCount = missingExtensions.length;
    notificationCallBack(`TOTAL EXTENSIONS : ${missingExtensionsCount}`);
    notificationCallBack("");
    notificationCallBack("");
    for (const ext of missingExtensions) {
      const name = ext.publisher + "." + ext.name;
      try {
        notificationCallBack("");
        notificationCallBack(`[x] - EXTENSION: ${ext.name} - INSTALLING`);
        await vscode.commands.executeCommand(
          "workbench.extensions.installExtension",
          name
        );
        notificationCallBack("");
        notificationCallBack(`[x] - EXTENSION: ${ext.name} INSTALLED.`);
        notificationCallBack(
          `      ${missingExtensions.indexOf(ext) +
            1} OF ${missingExtensionsCount} INSTALLED`,
          true
        );
        notificationCallBack("");
        addedExtensions.push(ext);
      } catch (err) {
        notificationCallBack("");
        notificationCallBack(`[x] - EXTENSION: ${ext.name} NOT INSTALLED.`);
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        notificationCallBack(`ERROR: ${err}`);
        notificationCallBack("");
        failedExtensions.push(ext);
      }
    }
    return new InstalledExtensionsSummary(addedExtensions, failedExtensions);
  }
}
