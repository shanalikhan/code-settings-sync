import { expect } from "chai";
import {
  changedDuringReview,
  gistPatch,
  planChanges
} from "../../src/changePlan";

describe("Gist change planning", () => {
  const local = [
    { gistName: "settings.json", content: "new" },
    { gistName: "same.json", content: "same" },
    { gistName: "notes.txt", content: "added" },
    { gistName: "cloudSettings", content: "new timestamp" }
  ];
  const remote = {
    "settings.json": { content: "old" },
    "same.json": { content: "same" },
    "deleted.txt": { content: "old" },
    "keybindingsMac.json": { content: "mac" },
    "large.json": { content: "prefix", truncated: true },
    cloudSettings: { content: "old timestamp" }
  };
  it("classifies only complete, syncable changes", () => {
    const plan = planChanges(local, remote);
    expect(plan.changes.map(c => c.name)).to.deep.equal([
      "deleted.txt",
      "notes.txt",
      "settings.json"
    ]);
    expect(plan.incomplete).to.deep.equal(["large.json"]);
    expect(plan.changes[0].after).to.equal(undefined);
    expect(plan.changes[1].before).to.equal(undefined);
  });
  it("sends only selected contents, explicit deletions and metadata", () => {
    const changes = planChanges(local, remote).changes;
    expect(gistPatch([changes[0], changes[2]], "stamp")).to.deep.equal({
      "deleted.txt": null,
      "settings.json": { content: "new" },
      cloudSettings: { content: "stamp" }
    });
    expect(Object.keys(gistPatch([], "stamp"))).to.deep.equal([]);
    expect(remote["deleted.txt"].content).to.equal("old");
  });
  it("detects selected edits that changed while the picker was open", () => {
    const changes = planChanges(local, remote).changes;
    expect(changedDuringReview(changes, remote)).to.equal(false);
    expect(
      changedDuringReview(changes, {
        ...remote,
        "settings.json": { content: "concurrent edit" }
      })
    ).to.equal(true);
    expect(
      changedDuringReview(changes, {
        ...remote,
        "notes.txt": { content: "created remotely" }
      })
    ).to.equal(true);
    expect(
      changedDuringReview(changes, {
        ...remote,
        "same.json": { content: "unrelated" }
      })
    ).to.equal(false);
  });
  it("compares names inherited from Object.prototype as ordinary file names", () => {
    const changes = planChanges(
      [{ gistName: "constructor", content: "sample" }],
      {}
    );
    expect(changes.changes.map(c => c.name)).to.deep.equal(["constructor"]);
  });
  it("preserves a remote file when its local copy is empty", () => {
    const plan = planChanges([{ gistName: "notes.txt", content: "" }], {
      "notes.txt": { content: "remote notes" }
    });
    expect(plan.changes).to.deep.equal([]);
  });
});
