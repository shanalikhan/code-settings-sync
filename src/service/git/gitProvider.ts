import fetch, { RequestInit } from "node-fetch";
import * as vscode from "vscode";

import localize from "../../localize";

type Provider = "GitHub" | "GitLab";
type Request = (
  url: string,
  options: RequestInit
) => Promise<{ status: number; json(): Promise<any> }>;

export async function createPrivateRepository(
  provider: Provider,
  name: string,
  token: string,
  request: Request = fetch
): Promise<string> {
  const github = provider === "GitHub";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "code-settings-sync"
  };
  headers[github ? "Authorization" : "PRIVATE-TOKEN"] = github
    ? "Bearer " + token
    : token;
  // Never follow a redirect carrying the creation token.
  const response = await request(
    github
      ? "https://api.github.com/user/repos"
      : "https://gitlab.com/api/v4/projects",
    {
      method: "POST",
      headers,
      redirect: "error",
      timeout: 30000,
      body: JSON.stringify(
        github ? { name, private: true } : { name, visibility: "private" }
      )
    }
  );
  if (response.status === 201) {
    const result = await response.json();
    const isPrivate = github
      ? result.private === true
      : result.visibility === "private";
    const url: string = github ? result.clone_url : result.http_url_to_repo;
    if (
      isPrivate &&
      typeof url === "string" &&
      url.startsWith(github ? "https://github.com/" : "https://gitlab.com/")
    )
      return url;
  }
  throw new Error(localize("cmd.gitRepository.error.creation", provider));
}

export async function chooseRepository(
  allowCreation: boolean
): Promise<string> {
  if (allowCreation) {
    const existing = localize("cmd.gitRepository.prompt.existing");
    const github = localize("cmd.gitRepository.prompt.create", "GitHub");
    const gitlab = localize("cmd.gitRepository.prompt.create", "GitLab");
    const choice = await vscode.window.showQuickPick([
      existing,
      github,
      gitlab
    ]);
    if (!choice) return "";
    if (choice !== existing) {
      const provider = choice === github ? "GitHub" : "GitLab";
      const name = await vscode.window.showInputBox({
        prompt: localize("cmd.gitRepository.prompt.name", provider),
        validateInput: value =>
          /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(value)
            ? undefined
            : localize("cmd.gitRepository.error.name")
      });
      if (!name) return "";
      const token = await vscode.window.showInputBox({
        prompt: localize("cmd.gitRepository.prompt.token", provider, name),
        password: true,
        ignoreFocusOut: true
      });
      if (!token || !token.trim()) return "";
      try {
        return await createPrivateRepository(provider, name, token.trim());
      } catch {
        throw new Error(localize("cmd.gitRepository.error.creation", provider));
      }
    }
  }
  return vscode.window.showInputBox({
    prompt: localize("cmd.gitRepository.prompt.repositoryUrl"),
    placeHolder: "https://github.com/user/repo.git or owner/repo",
    ignoreFocusOut: true
  });
}
