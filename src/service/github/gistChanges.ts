interface IGistRemoteFile {
  content?: string;
  truncated?: boolean;
}

export function CreateGistChanges<
  T extends { gistName: string; content: string }
>(remote: { [name: string]: IGistRemoteFile }, local: T[]) {
  const files: { [name: string]: { content: string } | null } = Object.create(
    null
  );
  const changedFiles: T[] = [];
  const deletedFiles: string[] = [];
  const names = new Set(local.map(file => file.gistName));
  for (const file of local) {
    const previous = remote[file.gistName];
    if (!previous || previous.truncated || previous.content !== file.content) {
      files[file.gistName] = { content: file.content };
      changedFiles.push(file);
    }
  }
  for (const name of Object.keys(remote)) {
    if (!names.has(name) && !name.startsWith("keybindings") && remote[name]) {
      files[name] = null;
      deletedFiles.push(name);
    }
  }
  const hasSettingsChanges = Object.keys(files).some(
    name => name !== "cloudSettings"
  );
  return { files, changedFiles, deletedFiles, hasSettingsChanges };
}
