export interface SettingChange {
  name: string;
  before?: string;
  after?: string;
}

interface LocalFile {
  gistName: string;
  content: string;
}

interface RemoteFiles {
  [name: string]: { content: string; truncated?: boolean };
}

export function planChanges(local: LocalFile[], remote: RemoteFiles) {
  const files = new Map<string, string>();
  local.forEach(file => files.set(file.gistName, file.content));
  const names = Array.from(
    new Set(Object.keys(remote).concat(Array.from(files.keys())))
  ).sort();
  const changes: SettingChange[] = [];
  const incomplete: string[] = [];
  names.forEach(name => {
    if (name === "cloudSettings") {
      return;
    }
    const original = Object.prototype.hasOwnProperty.call(remote, name)
      ? remote[name]
      : undefined;
    const before = original && original.content;
    const after = files.get(name);
    if (original && (original.truncated || typeof before !== "string")) {
      incomplete.push(name);
    } else if (after === undefined && name.startsWith("keybindings")) {
      // A Gist can hold separate keyboard shortcuts for the other OS.
      return;
    } else if (before !== after && after !== "") {
      changes.push({ name, before, after });
    }
  });
  return { changes, incomplete };
}

export function changedDuringReview(
  changes: SettingChange[],
  current: RemoteFiles
) {
  return changes.some(change => {
    const remote = Object.prototype.hasOwnProperty.call(current, change.name)
      ? current[change.name]
      : undefined;
    return (
      !!(remote && remote.truncated) ||
      (remote && remote.content) !== change.before
    );
  });
}

export function gistPatch(changes: SettingChange[], metadata: string) {
  const files: { [name: string]: { content: string } | null } = Object.create(
    null
  );
  changes.forEach(change => {
    files[change.name] =
      change.after === undefined ? null : { content: change.after };
  });
  if (changes.length) {
    files.cloudSettings = { content: metadata };
  }
  return files;
}
