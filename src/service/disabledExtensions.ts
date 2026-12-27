"use strict";

/**
 * Pure helpers for syncing the enabled/disabled state of extensions.
 *
 * The VS Code extension API (`vscode.extensions.all`) only exposes enabled
 * extensions, so disabled ones used to disappear from the synced list and
 * were then treated as deleted on other machines (issue #143).
 *
 * The full set of installed extensions (enabled + disabled) can be obtained
 * from the CLI (`code --list-extensions`). Subtracting the enabled ids
 * reported by the API yields the disabled ones. These helpers contain no
 * VS Code dependency so they can be unit tested in plain Node.
 */

export interface ExtensionStateEntry {
  publisher: string;
  name: string;
  enabled?: boolean;
}

export function extensionId(publisher: string, name: string): string {
  return `${publisher}.${name}`.toLowerCase();
}

export function normalizeExtensionId(id: string): string {
  return id.trim().toLowerCase();
}

/** Parse the stdout of `code --list-extensions` (one id per line). */
export function parseExtensionListOutput(output: string): string[] {
  const ids = output
    .split(/\r?\n/)
    .map(normalizeExtensionId)
    .filter(id => id.length > 0 && id.indexOf(".") > 0);
  return Array.from(new Set(ids)).sort();
}

/**
 * Ids that are installed on disk but not reported by the VS Code API,
 * i.e. the disabled extensions.
 */
export function computeDisabledIds(
  installedIds: string[],
  enabledIds: string[]
): string[] {
  const enabled = new Set(enabledIds.map(normalizeExtensionId));
  return parseExtensionListOutput(installedIds.join("\n")).filter(
    id => !enabled.has(id)
  );
}

/** Split `publisher.name` (name itself may contain dots). */
export function splitExtensionId(
  id: string
): { publisher: string; name: string } | null {
  const normalized = normalizeExtensionId(id);
  const dot = normalized.indexOf(".");
  if (dot <= 0 || dot === normalized.length - 1) {
    return null;
  }
  return {
    publisher: normalized.substring(0, dot),
    name: normalized.substring(dot + 1)
  };
}

/**
 * Given the remote (synced) extension list and the ids currently enabled
 * locally, return the ids that must be disabled locally so the local state
 * matches the remote state. Extensions missing locally are skipped here;
 * installing them is handled by the existing install flow, after which
 * this plan can be applied again.
 */
export function planDisableActions(
  remote: ExtensionStateEntry[],
  localEnabledIds: string[],
  ignoredNames: string[] = []
): string[] {
  const enabled = new Set(localEnabledIds.map(normalizeExtensionId));
  const ignored = new Set(ignoredNames.map(n => n.toLowerCase()));
  const toDisable = remote
    .filter(ext => ext.enabled === false)
    .filter(ext => !ignored.has(ext.name.toLowerCase()))
    .map(ext => extensionId(ext.publisher, ext.name))
    .filter(id => enabled.has(id));
  return Array.from(new Set(toDisable)).sort();
}
