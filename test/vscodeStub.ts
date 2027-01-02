// The "vscode" module only exists inside VS Code. This replaces it when the
// tests are started with `npm test`.
import { resolve } from "path";

const Module = require("module");
const root = resolve(__dirname, "../..");

process.env.VSCODE_NLS_CONFIG = JSON.stringify({ locale: "en" });

export const vscodeStub = {
  commands: {
    executeCommand: async (command: string, ...args: any[]): Promise<any> => {
      throw new Error(`Unexpected command ${command} ${args}`);
    }
  },
  extensions: {
    all: [] as any[],
    getExtension: () => ({ extensionPath: root })
  },
  window: {
    setStatusBarMessage: () => ({ dispose: () => undefined }),
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined
  },
  workspace: {
    getConfiguration: () => ({ get: () => undefined })
  }
};

const load = Module._load;
Module._load = function(request: string) {
  return request === "vscode" ? vscodeStub : load.apply(this, arguments);
};
