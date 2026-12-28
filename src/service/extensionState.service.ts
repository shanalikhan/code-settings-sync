"use strict";

import * as fs from "fs-extra";
import * as path from "path";
import {
  ExtensionInformation,
  ExtensionMetadata
} from "../models/extensionInformation.model";

interface IExtensionPackageMetadata {
  galleryApiUrl?: string;
  id?: string;
  downloadUrl?: string;
  publisherId?: string;
  publisherDisplayName?: string;
  date?: string;
  isBuiltin?: boolean;
}

interface IExtensionPackageJson {
  name?: string;
  publisher?: string;
  version?: string;
  uuid?: string;
  isBuiltin?: boolean;
  __metadata?: IExtensionPackageMetadata;
}

interface IExtensionsIndexEntry {
  identifier?: { id?: string; uuid?: string };
  version?: string;
  relativeLocation?: string;
  metadata?: IExtensionPackageMetadata;
}

export interface IExtensionStateChanges {
  toDisable: ExtensionInformation[];
  toEnable: ExtensionInformation[];
}

export class ExtensionStateService {
  public static GetExtensionFullName(extension: ExtensionInformation): string {
    return `${extension.publisher}.${extension.name}`.toLowerCase();
  }

  public static IsCodeSettingsSync(extension: ExtensionInformation): boolean {
    return extension.name === "code-settings-sync";
  }

  public static CreateExtensionFromPackageJSON(
    packageJSON: IExtensionPackageJson,
    disabled = false,
    indexedMetadata?: IExtensionPackageMetadata
  ): ExtensionInformation {
    const meta = packageJSON.__metadata || indexedMetadata || {};
    const data = new ExtensionMetadata(
      meta.galleryApiUrl || "",
      meta.id || packageJSON.uuid || "",
      meta.downloadUrl || "",
      meta.publisherId || packageJSON.publisher || "",
      meta.publisherDisplayName || packageJSON.publisher || "",
      meta.date || ""
    );

    const info = new ExtensionInformation();
    info.metadata = data;
    info.name = packageJSON.name || "";
    info.publisher = packageJSON.publisher || "";
    info.version = packageJSON.version || "";
    info.disabled = disabled;
    return info;
  }

  public static GetInstalledExtensionsFromFolder(
    extensionFolder: string
  ): ExtensionInformation[] {
    const installedExtensions: ExtensionInformation[] = [];
    if (!extensionFolder || !fs.existsSync(extensionFolder)) {
      return installedExtensions;
    }

    const folder = path.resolve(extensionFolder);
    const indexedById: { [id: string]: IExtensionsIndexEntry } = {};
    const preferredFolders: string[] = [];
    const extensionsJsonPath = path.join(folder, "extensions.json");

    if (fs.existsSync(extensionsJsonPath)) {
      try {
        const index = fs.readJSONSync(
          extensionsJsonPath
        ) as IExtensionsIndexEntry[];
        if (Array.isArray(index)) {
          index.forEach(item => {
            const id = item && item.identifier && item.identifier.id;
            if (!id) {
              return;
            }
            indexedById[id.toLowerCase()] = item;
            if (item.relativeLocation) {
              const relative = item.relativeLocation.replace(/\\/g, "/");
              const folderName = path.basename(relative);
              if (folderName && !preferredFolders.includes(folderName)) {
                preferredFolders.push(folderName);
              }
            }
          });
        }
      } catch (err) {
        console.warn(`Sync : Unable to read extensions.json: ${String(err)}`);
      }
    }

    let obsolete: { [folderName: string]: boolean } = {};
    const obsoletePath = path.join(folder, ".obsolete");
    if (fs.existsSync(obsoletePath)) {
      try {
        obsolete = fs.readJSONSync(obsoletePath) as {
          [folderName: string]: boolean;
        };
      } catch (err) {
        console.warn(`Sync : Unable to read .obsolete: ${String(err)}`);
      }
    }

    let folderEntries: string[] = [];
    try {
      folderEntries = fs.readdirSync(folder);
    } catch (err) {
      console.warn(`Sync : Unable to scan extension directory: ${String(err)}`);
      return installedExtensions;
    }

    const remainingFolders = folderEntries.filter(
      name => !preferredFolders.includes(name)
    );
    const orderedFolders = preferredFolders.concat(remainingFolders);
    const addedFullNames: string[] = [];

    orderedFolders.forEach(folderName => {
      if (obsolete[folderName]) {
        return;
      }

      const extensionPath = path.join(folder, folderName);
      try {
        if (!fs.statSync(extensionPath).isDirectory()) {
          return;
        }
      } catch (err) {
        return;
      }

      const packageFile = path.join(extensionPath, "package.json");
      if (!fs.existsSync(packageFile)) {
        return;
      }

      try {
        const packageJSON = fs.readJSONSync(
          packageFile
        ) as IExtensionPackageJson;
        if (
          !packageJSON ||
          packageJSON.isBuiltin ||
          !packageJSON.name ||
          !packageJSON.publisher
        ) {
          return;
        }

        const fullName = `${packageJSON.publisher}.${packageJSON.name}`.toLowerCase();
        if (addedFullNames.includes(fullName)) {
          return;
        }

        const indexed = indexedById[fullName];
        if (indexed && indexed.metadata && indexed.metadata.isBuiltin) {
          return;
        }

        const info = ExtensionStateService.CreateExtensionFromPackageJSON(
          packageJSON,
          false,
          indexed && indexed.metadata
        );
        if (!info.version && indexed && indexed.version) {
          info.version = indexed.version;
        }
        if (!info.metadata.id && indexed && indexed.identifier) {
          info.metadata.id = indexed.identifier.uuid || "";
        }

        installedExtensions.push(info);
        addedFullNames.push(fullName);
      } catch (err) {
        console.warn(
          `Sync : Unable to read extension package.json in ${folderName}: ${String(
            err
          )}`
        );
      }
    });

    return installedExtensions;
  }

  public static MergeFromExtensionFolder(
    apiExtensions: ExtensionInformation[],
    extensionFolder: string
  ): ExtensionInformation[] {
    const merged = apiExtensions.slice();
    const existingFullNames = merged.map(ext =>
      ExtensionStateService.GetExtensionFullName(ext)
    );
    merged.forEach(ext => {
      ext.disabled = false;
    });

    const diskExtensions = ExtensionStateService.GetInstalledExtensionsFromFolder(
      extensionFolder
    );
    diskExtensions.forEach(diskExt => {
      const fullName = ExtensionStateService.GetExtensionFullName(diskExt);
      if (!existingFullNames.includes(fullName)) {
        diskExt.disabled = true;
        merged.push(diskExt);
        existingFullNames.push(fullName);
      }
    });

    return merged;
  }

  public static GetMissingExtensions(
    remoteExtensions: ExtensionInformation[],
    localExtensions: ExtensionInformation[],
    ignoredExtensions: string[]
  ): ExtensionInformation[] {
    const localFullNames = localExtensions.map(ext =>
      ExtensionStateService.GetExtensionFullName(ext)
    );
    return remoteExtensions.filter(
      ext =>
        !ignoredExtensions.includes(ext.name) &&
        !localFullNames.includes(
          ExtensionStateService.GetExtensionFullName(ext)
        )
    );
  }

  public static GetDeletedExtensions(
    remoteExtensions: ExtensionInformation[],
    localExtensions: ExtensionInformation[],
    ignoredExtensions: string[]
  ): ExtensionInformation[] {
    const remoteFullNames = remoteExtensions.map(ext =>
      ExtensionStateService.GetExtensionFullName(ext)
    );
    const remoteTracksDisabledState = remoteExtensions.some(
      ext => typeof ext.disabled === "boolean"
    );
    return localExtensions.filter(
      ext =>
        !ExtensionStateService.IsCodeSettingsSync(ext) &&
        !remoteFullNames.includes(
          ExtensionStateService.GetExtensionFullName(ext)
        ) &&
        (remoteTracksDisabledState || !ext.disabled) &&
        !ignoredExtensions.includes(ext.name)
    );
  }

  public static GetStateChanges(
    remoteExtensions: ExtensionInformation[],
    localExtensions: ExtensionInformation[],
    ignoredExtensions: string[],
    skippedFullNames: string[] = []
  ): IExtensionStateChanges {
    const toDisable: ExtensionInformation[] = [];
    const toEnable: ExtensionInformation[] = [];
    const processedFullNames: string[] = [];
    const localByFullName: {
      [fullName: string]: ExtensionInformation;
    } = {};

    localExtensions.forEach(ext => {
      localByFullName[ExtensionStateService.GetExtensionFullName(ext)] = ext;
    });

    remoteExtensions.forEach(remoteExt => {
      const fullName = ExtensionStateService.GetExtensionFullName(remoteExt);
      if (
        ExtensionStateService.IsCodeSettingsSync(remoteExt) ||
        ignoredExtensions.includes(remoteExt.name) ||
        skippedFullNames.includes(fullName) ||
        processedFullNames.includes(fullName) ||
        typeof remoteExt.disabled !== "boolean"
      ) {
        return;
      }
      processedFullNames.push(fullName);

      const localExt = localByFullName[fullName];
      const currentlyDisabled = localExt ? !!localExt.disabled : false;
      if (remoteExt.disabled && !currentlyDisabled) {
        toDisable.push(remoteExt);
      } else if (!remoteExt.disabled && localExt && currentlyDisabled) {
        toEnable.push(remoteExt);
      }
    });

    return { toDisable, toEnable };
  }
}
