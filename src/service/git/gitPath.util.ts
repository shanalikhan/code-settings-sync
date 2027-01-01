import { FileService } from "../file.service";

/**
 * Maps sync "gist names" (which use "|" as a path separator, e.g.
 * "snippets|foo.json" or "|customized_sync|.htmlhintrc") to Git
 * repository file paths (which use "/" segments), and back.
 */
export default class GitPathUtil {
  public static readonly CUSTOMIZED_SYNC_FOLDER = "customized_sync";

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
