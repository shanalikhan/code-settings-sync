import { SyncMethod } from "../enums/syncMethod.enum";
import { state } from "../state";
import { GitHubConfig } from "./github/github.model";
import { GitConfig } from "./git/git.model";

export class CustomConfig {
  public ignoreUploadFiles: string[] = [
    "state.*",
    "syncLocalSettings.json",
    ".DS_Store",
    "sync.lock",
    "projects.json",
    "projects_cache_vscode.json",
    "projects_cache_git.json",
    "projects_cache_svn.json",
    "gpm_projects.json",
    "gpm-recentItems.json"
  ];
  public ignoreUploadFolders: string[] = [
    "workspaceStorage",
    "globalStorage",
    "History",
    "node_modules"
  ];
  public ignoreExtensions: string[] = [];
  public githubSettings: GitHubConfig = new GitHubConfig();
  public gitSettings: GitConfig = new GitConfig();
  public syncMethod: string = SyncMethod.GitHubGist;

  public version = Number(
    state.environment
      .getVersion()
      .split(".")
      .join("")
  );
  public supportedFileExtensions: string[] = ["json", "code-snippets"];
  public disableUpdateMessage = false;
  public customFiles: { [key: string]: string } = {};
  public hostName: string = null;
  public universalKeybindings = false;
  public autoUploadDelay = 20;
  public sortAlphabetically = false;
}
