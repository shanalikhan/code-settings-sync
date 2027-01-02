"use strict";
import * as vscode from "vscode";
import {
  ExtensionStateService,
  IExtensionManifest,
  IStateChange
} from "./extensionState.service";

export class ExtensionInformation {
  public static fromJSON(text: string) {
    try {
      // TODO: JSON.parse may throw error
      // Throw custom error should be more friendly
      const obj = JSON.parse(text);
      const meta = new ExtensionMetadata(
        obj.meta.galleryApiUrl,
        obj.meta.id,
        obj.meta.downloadUrl,
        obj.meta.publisherId,
        obj.meta.publisherDisplayName,
        obj.meta.date
      );
      const item = new ExtensionInformation();
      item.metadata = meta;
      item.name = obj.name;
      item.publisher = obj.publisher;
      item.version = obj.version;
      item.disabled = obj.disabled;
      return item;
    } catch (err) {
      throw new Error(err);
    }
  }

  public static fromJSONList(text: string) {
    const extList: ExtensionInformation[] = [];
    try {
      // TODO: JSON.parse may throw error
      // Throw custom error should be more friendly
      const list = JSON.parse(text);
      list.forEach(obj => {
        const meta = new ExtensionMetadata(
          obj.metadata.galleryApiUrl,
          obj.metadata.id,
          obj.metadata.downloadUrl,
          obj.metadata.publisherId,
          obj.metadata.publisherDisplayName,
          obj.metadata.date
        );
        const item = new ExtensionInformation();
        item.metadata = meta;
        item.name = obj.name;
        item.publisher = obj.publisher;
        item.version = obj.version;
        item.disabled = obj.disabled;

        if (item.name !== "code-settings-sync") {
          extList.push(item);
        }
      });
    } catch (err) {
      throw new Error(err);
    }

    return extList;
  }

  public metadata: ExtensionMetadata;
  public name: string;
  public version: string;
  public publisher: string;
  /** Not set if unknown, e.g. uploaded by an older version of Settings Sync. */
  public disabled?: boolean;
}

export class ExtensionMetadata {
  constructor(
    public galleryApiUrl: string,
    public id: string,
    public downloadUrl: string,
    public publisherId: string,
    public publisherDisplayName: string,
    public date: string
  ) {}
}

export class PluginService {
  public static async GetMissingExtensions(
    remoteExt: string,
    ignoredExtensions: string[]
  ): Promise<ExtensionInformation[]> {
    const remoteList = ExtensionInformation.fromJSONList(remoteExt);
    const localList = await this.CreateExtensionList(false);

    return remoteList.filter(
      ext =>
        !ignoredExtensions.includes(ext.name) &&
        !localList.map(e => e.name).includes(ext.name)
    );
  }

  public static async GetDeletedExtensions(
    remoteExtensions: ExtensionInformation[],
    ignoredExtensions: string[]
  ): Promise<ExtensionInformation[]> {
    const localExtensions = await this.CreateExtensionList(false);

    // Older versions of Settings Sync did not upload disabled extensions, so
    // one that is missing in their list was not necessarily uninstalled.
    const listsDisabled = remoteExtensions.some(
      ext => ext.disabled !== undefined
    );
    const running = vscode.extensions.all.map(ext => ext.id.toLowerCase());

    // for (var i = 0; i < remoteList.length; i++) {

    //     var ext = remoteList[i];
    //     var found: boolean = false;

    //     for (var j = 0; j < localList.length; j++) {
    //         var localExt = localList[j];
    //         if (ext.name == localExt.name) {
    //             found = true;
    //             break;
    //         }
    //     }
    //     if (!found) {
    //         deletedList.push(localExt);
    //     }

    // }

    return localExtensions.filter(
      ext =>
        ext.name !== "code-settings-sync" &&
        !remoteExtensions.map(e => e.name).includes(ext.name) &&
        !ignoredExtensions.includes(ext.name) &&
        (listsDisabled || running.includes(ExtensionStateService.GetId(ext)))
    );
  }

  /**
   * All installed extensions, including the disabled ones.
   */
  public static async CreateExtensionList(
    includeState: boolean
  ): Promise<ExtensionInformation[]> {
    const manifests = await ExtensionStateService.GetInstalledManifests();
    const disabledIds = includeState
      ? await ExtensionStateService.GetDisabledIds()
      : null;

    return Array.from(manifests.entries()).map(([id, manifest]) => {
      const info = PluginService.FromManifest(manifest);
      if (disabledIds) {
        info.disabled = disabledIds.has(id);
      }
      return info;
    });
  }

  /**
   * Enables and disables the installed extensions like in the given list.
   * `failed` has the changes that need to be made by hand.
   */
  public static async SyncDisabledState(
    extensionsJson: string,
    ignoredExtensions: string[]
  ): Promise<{ changed: IStateChange; failed: string[] }> {
    const change: IStateChange = { enable: [], disable: [] };
    const disabledIds = await ExtensionStateService.GetDisabledIds();
    if (!disabledIds) {
      return { changed: change, failed: [] };
    }

    const manifests = await ExtensionStateService.GetInstalledManifests();
    ExtensionInformation.fromJSONList(extensionsJson)
      .filter(ext => !ignoredExtensions.includes(ext.name))
      .forEach(ext => {
        const id = ExtensionStateService.GetId(ext);
        if (!manifests.has(id)) {
          return;
        }
        if (ext.disabled === true && !disabledIds.has(id)) {
          change.disable.push(id);
        } else if (ext.disabled === false && disabledIds.has(id)) {
          change.enable.push(id);
        }
      });

    const changed = await ExtensionStateService.Apply(
      change,
      disabledIds,
      manifests
    );
    return {
      changed,
      failed: change.disable.filter(id => !changed.disable.includes(id))
    };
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
    const toDelete = await PluginService.GetDeletedExtensions(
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
  ): Promise<ExtensionInformation[]> {
    let addedExtensions: ExtensionInformation[] = [];
    const missingExtensions = await PluginService.GetMissingExtensions(
      extensions,
      ignoredExtensions
    );
    if (missingExtensions.length === 0) {
      notificationCallBack("Sync : No Extensions needs to be installed.");
      return [];
    }
    addedExtensions = await PluginService.InstallWithAPI(
      missingExtensions,
      notificationCallBack
    );
    return addedExtensions;
  }

  public static async InstallWithAPI(
    missingExtensions: ExtensionInformation[],
    notificationCallBack: (...data: any[]) => void
  ): Promise<ExtensionInformation[]> {
    const addedExtensions: ExtensionInformation[] = [];
    const missingExtensionsCount = missingExtensions.length;
    notificationCallBack("TOTAL EXTENSIONS : " + missingExtensionsCount);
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
        throw new Error(err);
      }
    }
    return addedExtensions;
  }

  private static FromManifest(
    manifest: IExtensionManifest
  ): ExtensionInformation {
    const meta = manifest.__metadata || {
      id: manifest.uuid,
      publisherId: `${manifest.publisher}.${manifest.name}`,
      publisherDisplayName: manifest.publisher
    };
    const info = new ExtensionInformation();
    info.metadata = new ExtensionMetadata(
      meta.galleryApiUrl,
      meta.id,
      meta.downloadUrl,
      meta.publisherId,
      meta.publisherDisplayName,
      meta.date
    );
    info.name = manifest.name;
    info.publisher = manifest.publisher;
    info.version = manifest.version;
    return info;
  }
}
