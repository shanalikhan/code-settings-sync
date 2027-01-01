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

  describe("withToken", () => {
    it("should inject the token for GitHub hosts", () => {
      expect(
        GitUrlUtil.withToken(
          "https://github.com/octocat/settings.git",
          "abc123"
        )
      ).to.equals("https://x-access-token:abc123@github.com/octocat/settings.git");
    });

    it("should inject the token for GitLab hosts", () => {
      expect(
        GitUrlUtil.withToken(
          "https://gitlab.com/group/project.git",
          "abc123"
        )
      ).to.equals("https://oauth2:abc123@gitlab.com/group/project.git");
    });

    it("should leave other hosts alone", () => {
      expect(
        GitUrlUtil.withToken("https://example.com/repo.git", "abc123")
      ).to.equals("https://example.com/repo.git");
    });

    it("should leave ssh and local URLs alone", () => {
      expect(
        GitUrlUtil.withToken("git@github.com:octocat/settings.git", "abc123")
      ).to.equals("git@github.com:octocat/settings.git");
      expect(GitUrlUtil.withToken("/home/user/dotfiles", "abc123")).to.equals(
        "/home/user/dotfiles"
      );
    });

    it("should return the url unchanged when the token is empty", () => {
      expect(
        GitUrlUtil.withToken("https://github.com/octocat/settings.git", "")
      ).to.equals("https://github.com/octocat/settings.git");
      expect(
        GitUrlUtil.withToken("https://github.com/octocat/settings.git", null)
      ).to.equals("https://github.com/octocat/settings.git");
    });
  });
});