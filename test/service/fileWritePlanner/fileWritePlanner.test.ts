import { expect } from "chai";

import {
  FileWriteAction,
  FileWritePlanner
} from "../../../src/service/fileWritePlanner";

describe("FileWritePlanner.planFileWrite", () => {
  it("should write straight to disk when the file is not open", () => {
    const action = FileWritePlanner.planFileWrite({
      isDirty: false,
      isOpen: false
    });
    expect(action).to.equal(FileWriteAction.Disk);
  });

  it("should use the editor when the file is open and clean", () => {
    const action = FileWritePlanner.planFileWrite({
      isDirty: false,
      isOpen: true
    });
    expect(action).to.equal(FileWriteAction.Editor);
  });

  it("should skip the file when it has unsaved changes", () => {
    const action = FileWritePlanner.planFileWrite({
      isDirty: true,
      isOpen: true
    });
    expect(action).to.equal(FileWriteAction.Skip);
  });
});

describe("FileWritePlanner.normalizePathForCompare", () => {
  it("should convert backslashes and lowercase on Windows", () => {
    expect(
      FileWritePlanner.normalizePathForCompare(
        "C:\\Users\\Test\\settings.json",
        true
      )
    ).to.equal("c:/users/test/settings.json");
  });

  it("should keep the case on other platforms", () => {
    expect(
      FileWritePlanner.normalizePathForCompare("/Home/Test/settings.json", false)
    ).to.equal("/Home/Test/settings.json");
  });

  it("should collapse duplicate separators and drop a trailing one", () => {
    expect(
      FileWritePlanner.normalizePathForCompare("/home//test/", false)
    ).to.equal("/home/test");
  });

  it("should keep the root separator", () => {
    expect(FileWritePlanner.normalizePathForCompare("/", false)).to.equal(
      "/"
    );
  });
});

describe("FileWritePlanner.findOpenDocumentIndex", () => {
  const openPaths = ["/home/test/settings.json", "/home/test/keybindings.json"];

  it("should find an exact match", () => {
    expect(
      FileWritePlanner.findOpenDocumentIndex(
        openPaths,
        "/home/test/keybindings.json",
        false
      )
    ).to.equal(1);
  });

  it("should match mixed separators case-insensitively on Windows", () => {
    expect(
      FileWritePlanner.findOpenDocumentIndex(
        ["C:\\Users\\Test\\settings.json"],
        "c:/users/test/settings.json",
        true
      )
    ).to.equal(0);
  });

  it("should return -1 when the file is not open", () => {
    expect(
      FileWritePlanner.findOpenDocumentIndex(
        openPaths,
        "/home/test/snippets.json",
        false
      )
    ).to.equal(-1);
  });
});
