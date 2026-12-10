import { expect } from "chai";
import { File } from "../../../src/service/file.service";
import { GitHubService } from "../../../src/service/github/github.service";

describe("GitHubService changed-file PATCH", () => {
  const service = () => Object.create(GitHubService.prototype) as GitHubService;

  it("returns a minimal update without changing the GET response", () => {
    const original = {
      data: {
        id: "synthetic",
        owner: { login: "fixture" },
        files: {
          "settings.json": { content: "same", raw_url: "not-requested" },
          "old.json": { content: "removed" }
        }
      }
    };
    const result = service().UpdateGIST(original, [
      new File("settings.json", "same", "", "settings.json")
    ]);
    expect(result).to.deep.equal({
      data: { id: "synthetic", files: { "old.json": null } }
    });
    expect(original.data.files["old.json"].content).to.equal("removed");
  });

  it("sends only gist_id and file changes to the actual request method", async () => {
    const instance = service();
    let captured: any;
    (instance as any).github = {
      request: async (route: string, payload: any) => {
        captured = { route, payload };
        return { status: 200 };
      }
    };
    const input = {
      id: "synthetic",
      owner: "not-sent",
      files: { "settings.json": { content: "new" }, "old.json": null }
    };
    expect(await instance.SaveGIST(input)).to.equal(true);
    expect(captured).to.deep.equal({
      route: "PATCH /gists/:gist_id",
      payload: { gist_id: "synthetic", files: input.files }
    });
    expect(input).not.to.have.property("gist_id");
  });

  it("does not send an empty PATCH", async () => {
    const instance = service();
    (instance as any).github = {
      request: () => {
        throw new Error("unexpected request");
      }
    };
    expect(await instance.SaveGIST({ id: "synthetic", files: {} })).to.equal(
      true
    );
  });
});
