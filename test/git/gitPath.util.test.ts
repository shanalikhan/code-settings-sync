import { expect } from "chai";

import GitPathUtil from "../../src/service/git/gitPath.util";

describe("GitPathUtil", () => {
  describe("toRepositoryPath", () => {
    it("should keep single segment names unchanged", () => {
      expect(GitPathUtil.toRepositoryPath("settings.json")).to.equals(
        "settings.json"
      );
      expect(GitPathUtil.toRepositoryPath("cloudSettings")).to.equals(
        "cloudSettings"
      );
    });

    it("should convert gist name separators to repository paths", () => {
      expect(
        GitPathUtil.toRepositoryPath("snippets|foo.code-snippets")
      ).to.equals("snippets/foo.code-snippets");
    });

    it("should convert customized sync names under the sync folder", () => {
      expect(GitPathUtil.toRepositoryPath("|customized_sync|.htmlhintrc")).to.equals(
        "customized_sync/.htmlhintrc"
      );
    });

    it("should handle empty input", () => {
      expect(GitPathUtil.toRepositoryPath("")).to.equals("");
    });
  });

  describe("toGistName", () => {
    it("should keep single segment names unchanged", () => {
      expect(GitPathUtil.toGistName("settings.json")).to.equals("settings.json");
    });

    it("should convert repository paths to gist names", () => {
      expect(GitPathUtil.toGistName("snippets/foo.code-snippets")).to.equals(
        "snippets|foo.code-snippets"
      );
    });

    it("should restore the customized sync prefix", () => {
      expect(GitPathUtil.toGistName("customized_sync/.htmlhintrc")).to.equals(
        "|customized_sync|.htmlhintrc"
      );
    });

    it("should round trip with toRepositoryPath", () => {
      const names = [
        "settings.json",
        "keybindings.json",
        "cloudSettings",
        "snippets|foo.code-snippets",
        "|customized_sync|.htmlhintrc",
        "a|b|c.json"
      ];
      for (const name of names) {
        expect(GitPathUtil.toGistName(GitPathUtil.toRepositoryPath(name))).to.equals(
          name
        );
      }
    });
  });

  describe("findStaleFiles", () => {
    it("should report previously synced files missing from the new set", () => {
      expect(
        GitPathUtil.findStaleFiles(
          ["settings.json", "snippets/old.json", "cloudSettings"],
          ["settings.json", "cloudSettings"]
        )
      ).to.deep.equals(["snippets/old.json"]);
    });

    it("should ignore empty previous manifests", () => {
      expect(GitPathUtil.findStaleFiles([], ["settings.json"])).to.deep.equals(
        []
      );
      expect(
        GitPathUtil.findStaleFiles(["settings.json"], ["settings.json"])
      ).to.deep.equals([]);
    });
  });
});