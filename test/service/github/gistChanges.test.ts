import { expect } from "chai";
import { CreateGistChanges } from "../../../src/service/github/gistChanges";

describe("Gist upload changes", () => {
  const file = (gistName: string, content: string) => ({ gistName, content });

  it("keeps special object property names as ordinary filenames", () => {
    const result = CreateGistChanges({}, [file("__proto__", "synthetic")]);
    expect(Object.keys(result.files)).to.deep.equal(["__proto__"]);
    expect(result.files["__proto__"]).to.deep.equal({ content: "synthetic" });
  });

  it("omits identical content", () => {
    const result = CreateGistChanges({ "settings.json": { content: "same" } }, [
      file("settings.json", "same")
    ]);
    expect(result.files).to.deep.equal({});
    expect(result.hasSettingsChanges).to.equal(false);
  });

  it("includes only added and changed files", () => {
    const result = CreateGistChanges(
      { a: { content: "same" }, b: { content: "old" } },
      [file("a", "same"), file("b", "new"), file("c", "added")]
    );
    expect(result.files).to.deep.equal({
      b: { content: "new" },
      c: { content: "added" }
    });
    expect(result.changedFiles.map(item => item.gistName)).to.deep.equal([
      "b",
      "c"
    ]);
  });

  it("detects deletion-only uploads", () => {
    const result = CreateGistChanges({ removed: { content: "old" } }, []);
    expect(result.files).to.deep.equal({ removed: null });
    expect(result.deletedFiles).to.deep.equal(["removed"]);
    expect(result.hasSettingsChanges).to.equal(true);
  });

  it("preserves other-platform keybindings", () => {
    const result = CreateGistChanges(
      {
        "keybindingsMac.json": { content: "mac" },
        "keybindings.json": { content: "old" }
      },
      [file("keybindings.json", "new")]
    );
    expect(result.files).to.deep.equal({
      "keybindings.json": { content: "new" }
    });
  });

  it("allows an empty file to replace nonempty content", () => {
    expect(
      CreateGistChanges({ a: { content: "old" } }, [file("a", "")]).files
    ).to.deep.equal({ a: { content: "" } });
  });

  it("does not count metadata-only changes as settings changes", () => {
    const result = CreateGistChanges({ cloudSettings: { content: "old" } }, [
      file("cloudSettings", "new")
    ]);
    expect(result.hasSettingsChanges).to.equal(false);
    expect(result.files).to.deep.equal({ cloudSettings: { content: "new" } });
  });

  it("does not mutate the remote snapshot", () => {
    const remote = Object.freeze({
      old: Object.freeze({ content: "old", raw_url: "unused" })
    });
    CreateGistChanges(remote, [file("new", "new")]);
    expect(remote.old.content).to.equal("old");
  });

  it("treats missing or truncated content as changed", () => {
    const result = CreateGistChanges({ a: { truncated: true } }, [
      file("a", "local")
    ]);
    expect(result.hasSettingsChanges).to.equal(true);
    expect(result.files).to.deep.equal({ a: { content: "local" } });
  });
});
