/**
 * Pure helpers for normalizing Git repository URLs and building
 * authenticated URLs from a stored access token.
 */
export default class GitUrlUtil {
  /**
   * Expand "owner/repo" shorthand to a full GitHub URL.
   * Anything that already looks like a URL, ssh URL, file URL or
   * local path is returned unchanged.
   */
  public static expandShorthand(url: string): string {
    const trimmed = (url || "").trim();
    if (trimmed === "") {
      return trimmed;
    }
    if (/^[\w.-]+\/[\w.-]+$/.test(trimmed)) {
      return `https://github.com/${trimmed}.git`;
    }
    return trimmed;
  }

  /**
   * Inject an access token into an https URL so private repositories
   * can be cloned/fetched/pushed without an interactive credential prompt.
   * GitHub hosts use "x-access-token", GitLab hosts use "oauth2".
   * URLs that already carry user info, non-http schemes or hosts that
   * are neither GitHub nor GitLab are returned unchanged.
   */
  public static withToken(url: string, token: string): string {
    const target = (url || "").trim();
    const accessToken = (token || "").trim();
    if (target === "" || accessToken === "") {
      return target;
    }
    const match = /^(https:\/\/)([^@/]+@)?(.+)$/i.exec(target);
    if (!match) {
      return target;
    }
    const host = match[3].split("/")[0].toLowerCase();
    if (host.indexOf("github") === -1 && host.indexOf("gitlab") === -1) {
      return target;
    }
    const user = host.indexOf("gitlab") === -1 ? "x-access-token" : "oauth2";
    return `${match[1]}${user}:${accessToken}@${match[3]}`;
  }
}
