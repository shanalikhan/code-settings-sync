import { expect } from "chai";

import { createPrivateRepository } from "../../src/service/git/gitProvider";

describe("Private repository setup", () => {
  it("creates a private GitHub repo without embedding a token in the URL", async () => {
    const clone = "https://github.com/user/sync.git";
    const url = await createPrivateRepository(
      "GitHub",
      "sync",
      "test-key",
      async (api, options) => {
        expect(api).to.equal("https://api.github.com/user/repos");
        expect(options.redirect).to.equal("error");
        expect(options.headers).to.include({
          Authorization: "Bearer test-key"
        });
        expect(JSON.parse(String(options.body))).to.deep.equal({
          name: "sync",
          private: true
        });
        return {
          status: 201,
          json: async () => ({ clone_url: clone, private: true })
        };
      }
    );
    expect(url).to.equal(clone);
  });

  it("creates a private GitLab project and reads its HTTPS URL", async () => {
    const clone = "https://gitlab.com/user/sync.git";
    const url = await createPrivateRepository(
      "GitLab",
      "sync",
      "test-key",
      async (api, options) => {
        expect(api).to.equal("https://gitlab.com/api/v4/projects");
        expect(options.redirect).to.equal("error");
        expect(options.headers).to.include({ "PRIVATE-TOKEN": "test-key" });
        expect(JSON.parse(String(options.body))).to.deep.equal({
          name: "sync",
          visibility: "private"
        });
        return {
          status: 201,
          json: async () => ({ http_url_to_repo: clone, visibility: "private" })
        };
      }
    );
    expect(url).to.equal(clone);
  });

  it("refuses to upload if the new repository is public", async () => {
    const result = await createPrivateRepository(
      "GitHub",
      "sync",
      "test-key",
      async () => ({
        status: 201,
        json: async () => ({
          clone_url: "https://github.com/user/sync.git",
          private: false
        })
      })
    ).catch(() => "");
    expect(result).to.equal("");
  });
});
