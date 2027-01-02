import * as fs from "fs-extra";
import * as path from "path";

import { FileService } from "../file.service";

/**
 * Maps sync "gist names" (which use "|" as a path separator, e.g.
 * "snippets|foo.json" or "|customized_sync|.htmlhintrc") to Git
 * repository file paths (which use "/" segments), and back.
 */
export default class GitPathUtil {
  public static readonly CUSTOMIZED_SYNC_FOLDER = "customized_sync";

  // Reject ambiguous separators and check every existing component, including
  // the leaf, before using files from a remote manifest or checkout.
  public static async validateFile(root: string, name: string): Promise<void> {
    const parts = name.split("/");
    if (
      parts.some(
        part =>
          !part ||
          /[\\|:\r\n]|[. ]$/.test(part) ||
          /^(\.git|syncLocalSettings\.json|globalStorage)$/i.test(part)
      )
    ) {
      throw new Error("Invalid Settings Sync file path");
    }
    let current = root;
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]);
      try {
        const stat = await fs.lstat(current);
        if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
          throw new Error(
            "Settings Sync requires regular files and directories"
          );
        }
      } catch (err) {
        if (err.code === "ENOENT") return;
        throw err;
      }
    }
  }

  public static toRepositoryPath(gistName: string): string {
    return (gistName || "")
      .split("|")
      .filter(segment => segment !== "")
      .join("/");
  }

  public static toGistName(repositoryPath: string): string {
    const segments = (repositoryPath || "")
      .split("/")
      .filter(segment => segment !== "" && segment !== ".");
    if (
      segments.length > 1 &&
      segments[0] === GitPathUtil.CUSTOMIZED_SYNC_FOLDER
    ) {
      return FileService.CUSTOMIZED_SYNC_PREFIX + segments.slice(1).join("|");
    }
    return segments.join("|");
  }

  /**
   * Files that were synced before but are absent from the new upload
   * set, based on the previously written manifest.
   */
  public static findStaleFiles(
    previousFiles: string[],
    currentFiles: string[]
  ): string[] {
    const current = new Set(currentFiles);
    return (previousFiles || []).filter(
      file => file !== "" && !current.has(file)
    );
  }
}
