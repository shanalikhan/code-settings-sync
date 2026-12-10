import { expect } from "chai";
import Commons from "../../../src/commons";
import { File } from "../../../src/service/file.service";

describe("Upload change summary", () => {
  it("shows changed and deleted filenames without unchanged files", () => {
    const lines: string[] = [];
    const original = Commons.outputChannel;
    Commons.outputChannel = {
      appendLine: (line: string) => lines.push(line),
      append: (line: string) => lines.push(line),
      show: () => undefined
    } as any;
    try {
      const commons = Object.create(Commons.prototype);
      commons.state = { environment: { getVersion: () => "fixture" } };
      commons.ShowSummaryOutput(
        true,
        [new File("changed.json", "synthetic", "", "changed.json")],
        [],
        null,
        [],
        {
          customConfig: { githubSettings: { token: null } },
          extConfig: { gist: "synthetic", removeExtensions: false },
          publicGist: false
        } as any,
        ["deleted.json"]
      );
      const output = lines.join("\n");
      expect(output).to.contain("changed.json > changed.json");
      expect(output).to.contain("Files Deleted:\n  deleted.json");
      expect(output).not.to.contain("unchanged.json");
    } finally {
      Commons.outputChannel = original;
    }
  });
});
