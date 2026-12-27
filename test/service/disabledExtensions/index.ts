import * as assert from "assert";
import {
  computeDisabledIds,
  parseExtensionListOutput,
  planDisableActions,
  splitExtensionId
} from "../../../src/service/disabledExtensions";

describe("disabledExtensions", () => {
  it("parses CLI output, normalizes and dedupes", () => {
    assert.deepStrictEqual(
      parseExtensionListOutput("MS-Python.Python\r\nms-python.python\n\ndbaeumer.vscode-eslint\n"),
      ["dbaeumer.vscode-eslint", "ms-python.python"]
    );
  });

  it("computes disabled as installed minus enabled", () => {
    assert.deepStrictEqual(
      computeDisabledIds(
        ["a.one", "b.two", "c.three"],
        ["A.One", "c.three"]
      ),
      ["b.two"]
    );
  });

  it("splits ids keeping dots in the name", () => {
    assert.deepStrictEqual(splitExtensionId("pub.my.ext"), {
      publisher: "pub",
      name: "my.ext"
    });
    assert.strictEqual(splitExtensionId("nodot"), null);
  });

  it("plans disabling only remote-disabled, locally enabled, not ignored", () => {
    const remote = [
      { publisher: "a", name: "one", enabled: false },
      { publisher: "b", name: "two", enabled: true },
      { publisher: "c", name: "three", enabled: false },
      { publisher: "d", name: "four", enabled: false },
      { publisher: "e", name: "five" }
    ];
    assert.deepStrictEqual(
      planDisableActions(remote, ["a.one", "b.two", "c.three", "e.five"], ["three"]),
      ["a.one"]
    );
  });
});
