import * as fs from "fs-extra";
import { basename, join } from "path";
import * as vscode from "vscode";
import { state } from "../state";

const DISABLED_EXTENSIONS_KEY = "extensionsIdentifiers/disabled";

export interface IExtensionManifest {
  name: string;
  publisher: string;
  version: string;
  extensionPack?: string[];
  extensionDependencies?: string[];
  [key: string]: any;
}

export interface IStateChange {
  /** Extensions that should end up enabled. */
  enable: string[];
  /** Extensions that should end up disabled. */
  disable: string[];
}

export class ExtensionStateService {
  public static GetId(ext: { name: string; publisher: string }): string {
    return `${ext.publisher}.${ext.name}`.toLowerCase();
  }

  /**
   * Ids of the extensions that are disabled globally, or null if this cannot be
   * determined. There is no API for it, so it is read (never written) from the
   * database VS Code itself keeps it in. Extensions that are only disabled in
   * the current workspace are not included.
   */
  public static async GetDisabledIds(): Promise<Set<string> | null> {
    const database = join(
      state.environment.USER_FOLDER,
      "globalStorage",
      "state.vscdb"
    );
    if (
      !(await fs.pathExists(database)) ||
      (await ExtensionStateService.UsesProfiles())
    ) {
      return null;
    }

    try {
      // Only available in VS Code 1.101 (Node.js 22) and later.
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        const row = db
          .prepare("SELECT value FROM ItemTable WHERE key = ?")
          .get(DISABLED_EXTENSIONS_KEY);
        const disabled: Array<{ id: string }> = row
          ? JSON.parse(row.value.toString())
          : [];
        return new Set(disabled.map(({ id }) => id.toLowerCase()));
      } finally {
        db.close();
      }
    } catch (err) {
      console.error("Sync : Unable to read the disabled extensions.", err);
      return null;
    }
  }

  /**
   * Manifests of all installed extensions by id. vscode.extensions.all leaves
   * out the disabled ones, those are read from the extensions folder.
   */
  public static async GetInstalledManifests(): Promise<
    Map<string, IExtensionManifest>
  > {
    const manifests = new Map<string, IExtensionManifest>();
    for (const folder of await ExtensionStateService.GetExtensionFolders()) {
      const path = join(
        state.environment.EXTENSION_FOLDER,
        folder,
        "package.json"
      );
      if (await fs.pathExists(path)) {
        const manifest: IExtensionManifest = await fs.readJson(path);
        manifests.set(ExtensionStateService.GetId(manifest), manifest);
      }
    }
    vscode.extensions.all
      .filter(ext => !ext.packageJSON.isBuiltin)
      .forEach(({ packageJSON }) =>
        manifests.set(ExtensionStateService.GetId(packageJSON), packageJSON)
      );
    return manifests;
  }

  /**
   * Enables and disables extensions with the commands VS Code has for it.
   * Returns the changes that were made.
   *
   * A single extension can be enabled, but the only way to disable one is to
   * disable all of them and to enable the others again. This is not started if
   * it is known in advance that it would end in another state than intended.
   */
  public static async Apply(
    change: IStateChange,
    disabledIds: Set<string>,
    manifests: Map<string, IExtensionManifest>
  ): Promise<IStateChange> {
    for (const id of change.enable) {
      await ExtensionStateService.Enable(id);
    }

    const disabled = new Set(
      [...Array.from(disabledIds), ...change.disable].filter(
        id => manifests.has(id) && !change.enable.includes(id)
      )
    );
    const enabled = Array.from(manifests.keys()).filter(
      id => !disabled.has(id)
    );

    // Enabling an extension also enables its dependencies and the extensions
    // in its pack.
    const alsoEnabled = ExtensionStateService.GetRequired(enabled, manifests);
    const disable = change.disable.filter(id => !alsoEnabled.has(id));
    const wouldEnable = Array.from(disabled).some(
      id => alsoEnabled.has(id) && !change.disable.includes(id)
    );
    if (disable.length === 0 || wouldEnable) {
      return { enable: change.enable, disable: [] };
    }

    try {
      // Does nothing for an enabled extension, but fails if VS Code will not be
      // able to enable it again, e.g. offline or if it is not in the Marketplace.
      await Promise.all(enabled.map(ExtensionStateService.Enable));
    } catch (err) {
      console.error("Sync : Unable to disable extensions.", err);
      return { enable: change.enable, disable: [] };
    }

    await vscode.commands.executeCommand(
      "workbench.extensions.action.disableAll"
    );
    try {
      await Promise.all(enabled.map(ExtensionStateService.Enable));
    } catch (err) {
      await vscode.commands.executeCommand(
        "workbench.extensions.action.enableAll"
      );
      throw err;
    }
    return { enable: change.enable, disable };
  }

  private static async Enable(id: string): Promise<void> {
    await vscode.commands.executeCommand(
      "workbench.extensions.installExtension",
      id,
      { enable: true }
    );
  }

  private static GetRequired(
    ids: string[],
    manifests: Map<string, IExtensionManifest>
  ): Set<string> {
    const required = new Set<string>();
    const queue = [...ids];
    while (queue.length > 0) {
      const manifest = manifests.get(queue.pop());
      if (manifest) {
        [
          ...(manifest.extensionPack || []),
          ...(manifest.extensionDependencies || [])
        ]
          .map(id => id.toLowerCase())
          .filter(id => !required.has(id))
          .forEach(id => {
            required.add(id);
            queue.push(id);
          });
      }
    }
    return required;
  }

  /**
   * An extension cannot find out which profile is active, and every profile has
   * its own extensions.
   */
  private static async UsesProfiles(): Promise<boolean> {
    const storage = join(
      state.environment.USER_FOLDER,
      "globalStorage",
      "storage.json"
    );
    if (!(await fs.pathExists(storage))) {
      return false;
    }
    const { userDataProfiles } = await fs.readJson(storage);
    return !!userDataProfiles && userDataProfiles.length > 0;
  }

  private static async GetExtensionFolders(): Promise<string[]> {
    if (await ExtensionStateService.UsesProfiles()) {
      return [];
    }
    const root = state.environment.EXTENSION_FOLDER;
    const installed = join(root, "extensions.json");
    if (await fs.pathExists(installed)) {
      const entries: any[] = await fs.readJson(installed);
      return entries.map(
        entry => entry.relativeLocation || basename(entry.location.path)
      );
    }

    // Older versions of VS Code: every folder that is not waiting to be deleted.
    const obsolete = join(root, ".obsolete");
    const ignored = (await fs.pathExists(obsolete))
      ? await fs.readJson(obsolete)
      : {};
    return (await fs.readdir(root)).filter(folder => !ignored[folder]);
  }
}
