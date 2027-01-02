"use strict";

import fetch from "node-fetch";
import * as vscode from "vscode";
import Commons from "../commons";
import { SyncMethod } from "../enums";
import localize from "../localize";
import { state } from "../state";

export enum RepositoryHost {
  GitHub = "GitHub",
  GitLab = "GitLab"
}

export class RepositorySetupService {
  /**
   * Asks where to store the settings.
   * @returns false if it was cancelled
   */
  public static async SelectSyncMethod(): Promise<boolean> {
    const gist = localize("cmd.otherOptions.syncMethod.gist");
    const repository = localize("cmd.otherOptions.syncMethod.repository");
    const selected = await vscode.window.showQuickPick([gist, repository], {
      ignoreFocusOut: true
    });
    if (selected === repository) {
      return this.SetupRepository();
    }
    if (selected === gist) {
      await this.save({ syncMethod: SyncMethod.Gist });
      vscode.window.showInformationMessage(
        localize("cmd.otherOptions.syncMethod.gistDone")
      );
      return true;
    }
    return false;
  }

  /**
   * Asks for a repository, which can be created, and a branch.
   * @returns false if it was cancelled
   */
  public static async SetupRepository(): Promise<boolean> {
    const existing = localize("repositorySetup.existing");
    const hosts = [RepositoryHost.GitHub, RepositoryHost.GitLab];
    const create = hosts.map(name => localize("repositorySetup.create", name));
    const selected = await vscode.window.showQuickPick([existing, ...create], {
      ignoreFocusOut: true
    });
    if (!selected) {
      return false;
    }

    const config = await state.commons.GetCustomSettings();
    let url: string;
    let token: string;
    if (selected === existing) {
      url = await this.ask("url", config.repositoryUrl);
      token = url && (await this.ask("token", "", true));
    } else {
      const host = hosts[create.indexOf(selected)];
      const server = await this.ask(
        "server",
        `https://${host.toLowerCase()}.com`
      );
      token = server && (await this.ask("createToken", "", true));
      const name = token && (await this.ask("name", "vscode-settings"));
      if (!name) {
        return false;
      }
      try {
        url = await this.CreateRepository(host, server, token, name);
      } catch (err) {
        Commons.LogException(err, `Sync: ${err.message}`, true);
        return false;
      }
      // Save it now, so that it is not lost if the next question is cancelled.
      await this.save({ repositoryUrl: url, repositoryToken: token });
    }
    if (!url || token === undefined) {
      return false;
    }

    const branch = await this.ask("branch", config.repositoryBranch);
    if (!branch) {
      return false;
    }
    await this.save({
      syncMethod: SyncMethod.Repository,
      repositoryUrl: url,
      repositoryToken: token,
      repositoryBranch: branch,
      downloadPublicGist: false
    });
    vscode.window.showInformationMessage(
      localize("cmd.otherOptions.syncMethod.repositoryDone", url, branch)
    );
    return true;
  }

  /**
   * Creates a private repository.
   * @returns the URL to clone it
   */
  public static async CreateRepository(
    host: RepositoryHost,
    server: string,
    token: string,
    name: string
  ): Promise<string> {
    const isGitHub = host === RepositoryHost.GitHub;
    server = server.replace(/\/+$/, "");
    const api = !isGitHub
      ? `${server}/api/v4/projects`
      : /^https:\/\/(www\.)?github\.com$/i.test(server)
      ? "https://api.github.com/user/repos"
      : `${server}/api/v3/user/repos`;

    const res = await fetch(api, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(isGitHub
          ? { Authorization: `token ${token}` }
          : { "PRIVATE-TOKEN": token })
      },
      body: JSON.stringify(
        isGitHub ? { name, private: true } : { name, visibility: "private" }
      )
    });
    const body = await res.text();
    if (!res.ok) {
      throw new Error(
        localize("repositorySetup.createFailed", `${res.status} ${body}`)
      );
    }
    const repository = JSON.parse(body);
    return isGitHub ? repository.clone_url : repository.http_url_to_repo;
  }

  private static async ask(
    key: string,
    value: string,
    password: boolean = false
  ): Promise<string | undefined> {
    const input = await vscode.window.showInputBox({
      ignoreFocusOut: true,
      password,
      prompt: localize(`repositorySetup.${key}`),
      value
    });
    return input && input.trim();
  }

  private static async save(changes: object) {
    const config = await state.commons.GetCustomSettings();
    Object.assign(config, changes);
    await state.commons.SetCustomSettings(config);
    state.commons.webviewService.UpdateSettingsPage(
      config,
      state.commons.GetSettings()
    );
  }
}
