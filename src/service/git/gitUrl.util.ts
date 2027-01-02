import * as path from "path";
import { URL } from "url";

export default class GitUrlUtil {
  public static expandShorthand(url: string): string {
    const trimmed = (url || "").trim();
    if (/^[\w][\w.-]*\/[\w.-]+$/.test(trimmed)) {
      return (
        "https://github.com/" +
        trimmed +
        (trimmed.endsWith(".git") ? "" : ".git")
      );
    }
    return trimmed;
  }

  // Authentication belongs to Git's credential helper or SSH agent. Never
  // attach a gist token to a remote or persist credentials supplied in URLs.
  public static isValid(target: string): boolean {
    if (!target || /^-|[\r\n]/.test(target)) {
      return false;
    }
    if (
      path.isAbsolute(target) ||
      /^[a-z]:[\\/]/i.test(target) ||
      /^\.{1,2}[\\/]/.test(target)
    ) {
      return true;
    }
    if (/^[\w.-]+@[\w.-]+:[^:]/.test(target)) {
      return true;
    }
    if (!/^(https|ssh|file):\/\//i.test(target) || /[?#\\]/.test(target)) {
      return false;
    }
    try {
      const url = new URL(target);
      return !url.password && (!url.username || url.protocol === "ssh:");
    } catch {
      return false;
    }
  }
}
