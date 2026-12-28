import { expect } from "chai";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";

import {
  ExtensionInformation,
  ExtensionMetadata
} from "../../src/models/extensionInformation.model";
import { ExtensionStateService } from "../../src/service/extensionState.service";

function makeExtension(
  publisher: string,
  name: string,
  disabled?: boolean
): ExtensionInformation {
  const extension = new ExtensionInformation();
  extension.metadata = new ExtensionMetadata("", "", "", "", "", "");
  extension.publisher = publisher;
  extension.name = name;
  extension.version = "1.0.0";
  if (typeof disabled === "boolean") {
    extension.disabled = disabled;
  }
  return extension;
}

describe("ExtensionStateService", () => {
  let tempFolder: string;

  beforeEach(() => {
    tempFolder = fs.mkdtempSync(
      path.join(os.tmpdir(), "settings-sync-extension-state-")
    );
  });

  afterEach(() => {
    fs.removeSync(tempFolder);
  });

  it("preserves explicit disabled state and legacy entries without the flag", () => {
    const extensions = ExtensionInformation.fromJSONList(
      JSON.stringify([
        {
          metadata: {},
          name: "disabled-extension",
          publisher: "publisher-a",
          version: "1.0.0",
          disabled: true
        },
        {
          metadata: {},
          name: "enabled-extension",
          publisher: "publisher-a",
          version: "1.0.0",
          disabled: false
        },
        {
          meta: {},
          name: "legacy-extension",
          publisher: "publisher-a",
          version: "1.0.0"
        }
      ])
    );

    expect(extensions).to.have.lengthOf(3);
    expect(extensions[0].disabled).to.equal(true);
    expect(extensions[1].disabled).to.equal(false);
    expect(extensions[2].disabled).to.equal(undefined);
  });

  it("uses publisher.name as the extension identity", () => {
    const remote = [makeExtension("publisher-a", "same-name", false)];
    const local = [makeExtension("publisher-b", "same-name", false)];

    const missing = ExtensionStateService.GetMissingExtensions(
      remote,
      local,
      []
    );
    const deleted = ExtensionStateService.GetDeletedExtensions(
      remote,
      local,
      []
    );

    expect(missing).to.have.lengthOf(1);
    expect(missing[0].publisher).to.equal("publisher-a");
    expect(deleted).to.have.lengthOf(1);
    expect(deleted[0].publisher).to.equal("publisher-b");
  });

  it("keeps local disabled extensions when reading a legacy gist", () => {
    const legacyRemote = [makeExtension("publisher", "remote", undefined)];
    const local = [
      makeExtension("publisher", "enabled-but-removed-remotely", false),
      makeExtension("publisher", "local-disabled", true)
    ];

    const legacyDeleted = ExtensionStateService.GetDeletedExtensions(
      legacyRemote,
      local,
      []
    );
    expect(legacyDeleted.map(ext => ext.name)).to.deep.equal([
      "enabled-but-removed-remotely"
    ]);

    const stateAwareRemote = [
      makeExtension("publisher", "remote", false)
    ];
    const stateAwareDeleted = ExtensionStateService.GetDeletedExtensions(
      stateAwareRemote,
      local,
      []
    );
    expect(stateAwareDeleted.map(ext => ext.name)).to.have.members([
      "enabled-but-removed-remotely",
      "local-disabled"
    ]);
  });

  it("computes enable and disable changes only for explicit remote state", () => {
    const local = [
      makeExtension("publisher", "enable-me", false),
      makeExtension("publisher", "disable-me", true),
      makeExtension("publisher", "legacy", true),
      makeExtension("publisher", "already-enabled", false),
      makeExtension("publisher", "ignored", false),
      makeExtension("publisher", "failed-install", false)
    ];
    const remote = [
      makeExtension("publisher", "enable-me", true),
      makeExtension("publisher", "disable-me", false),
      makeExtension("publisher", "legacy", undefined),
      makeExtension("publisher", "already-enabled", false),
      makeExtension("publisher", "new-disabled", true),
      makeExtension("publisher", "new-enabled", false),
      makeExtension("publisher", "ignored", true),
      makeExtension("publisher", "failed-install", true)
    ];

    const changes = ExtensionStateService.GetStateChanges(
      remote,
      local,
      ["ignored"],
      ["publisher.failed-install"]
    );

    expect(changes.toDisable.map(ext => ext.name)).to.deep.equal([
      "enable-me",
      "new-disabled"
    ]);
    expect(changes.toEnable.map(ext => ext.name)).to.deep.equal([
      "disable-me"
    ]);
  });

  it("finds disk-only extensions and marks them disabled when merging", () => {
    const enabledFolder = path.join(tempFolder, "publisher.enabled-1.0.0");
    const disabledFolder = path.join(tempFolder, "publisher.disabled-2.0.0");
    const obsoleteFolder = path.join(tempFolder, "publisher.obsolete-0.1.0");

    fs.ensureDirSync(enabledFolder);
    fs.ensureDirSync(disabledFolder);
    fs.ensureDirSync(obsoleteFolder);
    fs.writeJsonSync(path.join(enabledFolder, "package.json"), {
      name: "enabled",
      publisher: "publisher",
      version: "1.0.0"
    });
    fs.writeJsonSync(path.join(disabledFolder, "package.json"), {
      name: "disabled",
      publisher: "publisher",
      version: "2.0.0"
    });
    fs.writeJsonSync(path.join(obsoleteFolder, "package.json"), {
      name: "obsolete",
      publisher: "publisher",
      version: "0.1.0"
    });
    fs.writeJsonSync(path.join(tempFolder, ".obsolete"), {
      "publisher.obsolete-0.1.0": true
    });
    fs.writeJsonSync(path.join(tempFolder, "extensions.json"), [
      {
        identifier: { id: "publisher.enabled", uuid: "enabled-uuid" },
        version: "1.0.0",
        relativeLocation: "publisher.enabled-1.0.0",
        metadata: {
          id: "enabled-uuid",
          publisherDisplayName: "Publisher"
        }
      }
    ]);

    const diskExtensions = ExtensionStateService.GetInstalledExtensionsFromFolder(
      tempFolder
    );
    expect(diskExtensions.map(ext => ext.name)).to.have.members([
      "enabled",
      "disabled"
    ]);

    const apiExtensions = [
      makeExtension("publisher", "enabled", false)
    ];
    const merged = ExtensionStateService.MergeFromExtensionFolder(
      apiExtensions,
      tempFolder
    );
    const byName: { [name: string]: ExtensionInformation } = {};
    merged.forEach(ext => {
      byName[ext.name] = ext;
    });

    expect(merged).to.have.lengthOf(2);
    expect(byName.enabled.disabled).to.equal(false);
    expect(byName.disabled.disabled).to.equal(true);
  });
});
