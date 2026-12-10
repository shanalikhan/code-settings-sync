"use strict";

// Run compiled tests outside the extension host without user settings or network.
const Module = require("module");
const path = require("path");
const Mocha = require("mocha");
const load = Module._load;
Module._load = function(name, parent, main) {
  if (name === "vscode") return {};
  if (name.endsWith("/localize")) return { default: key => key };
  return load.call(this, name, parent, main);
};
const mocha = new Mocha();
const root = process.argv[2] || path.join(__dirname, "..");
for (const file of [
  "gistChanges.test.js",
  "githubService.test.js",
  "summary.test.js"
]) {
  const testPath = path.join(root, "out/test/service/github", file);
  if (process.argv[2] && file === "gistChanges.test.js") continue;
  mocha.addFile(testPath);
}
mocha.run(failures => {
  Module._load = load;
  process.exitCode = failures ? 1 : 0;
});
