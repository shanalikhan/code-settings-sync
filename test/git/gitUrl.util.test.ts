import { expect } from "chai";

import GitUrlUtil from "../../src/service/git/gitUrl.util";

describe("GitUrlUtil", () => {
  describe("expandShorthand", () => {
    it("should expand owner/repo to a GitHub URL", () => {
      expect(GitUrlUtil.expandShorthand("octocat/settings")).to.equals(
        "https://github.com/octocat/settings.git"
      );
    });

    it("should leave full URLs unchanged", () => {
      expect(
        GitUrlUtil.expandShorthand("https://github.com/octocat/settings.git")
      ).to.equals("https://github.com/octocat/settings.git");
      expect(
        GitUrlUtil.expandShorthand("git@github.com:octocat/settings.git")
      ).to.equals("git@github.com:octocat/settings.git");
      expect(
        GitUrlUtil.expandShorthand("https://gitlab.com/group/project.git")
      ).to.equals("https://gitlab.com/group/project.git");
    });

    it("should leave local paths unchanged", () => {
      expect(GitUrlUtil.expandShorthand("/home/user/dotfiles")).to.equals(
        "/home/user/dotfiles"
      );
      expect(GitUrlUtil.expandShorthand("C:\\Users\\user\\dotfiles")).to.equals(
        "C:\\Users\\user\\dotfiles"
      );
    });

    it("should handle empty input", () => {
      expect(GitUrlUtil.expandShorthand("")).to.equals("");
      expect(GitUrlUtil.expandShorthand("   ")).to.equals("");
    });
  });

  it("accepts Git URLs and keeps explicit local paths local", () => {
    for (const url of [
      "./settings",
      "../settings",
      "/home/user/repo",
      "file:///tmp/settings",
      "git@github.com:user/settings",
      "ssh://git@example.com/settings",
      "https://gitlab.com/user/settings"
    ]) {
      expect(GitUrlUtil.expandShorthand(url)).to.equal(url);
      expect(GitUrlUtil.isValid(url)).to.equal(true);
    }
  });

  it("rejects credentials, options and unsupported transports", () => {
    for (const url of [
      "https://user:secret@github.com/repo",
      "https://example.com/repo?token=value",
      "http://example.com/settings",
      "--help",
      "other::settings"
    ]) {
      expect(GitUrlUtil.isValid(url)).to.equal(false);
    }
  });
});
