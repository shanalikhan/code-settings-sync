/**
 * Registers a minimal stub for the `vscode` module so that the unit tests
 * can run under plain `mocha` (`npm test`) without an extension host.
 *
 * `require("vscode")` only resolves inside a real extension host (the
 * `vscode` npm package ships type definitions and the test runner, but no
 * runtime entry). The stub is registered through `--require` before any
 * test file is loaded. When tests are run from the editor with the
 * "Launch Tests" configuration, the host provides the real module and
 * testrunner only picks up `*.test.js` files, so this file takes no part
 * in the run.
 */
const Module = require("module");

const extensionPath = process.cwd();

// localize.ts resolves the language pack from the extension path when it is
// imported, so make sure a locale is available outside of VS Code.
process.env.VSCODE_NLS_CONFIG =
  process.env.VSCODE_NLS_CONFIG || JSON.stringify({ locale: "en" });

const disposable = { dispose: () => undefined };

const vscodeStub = {
  version: "1.35.1",
  extensions: {
    all: [],
    getExtension: (extensionId: string) =>
      extensionId === "Shan.code-settings-sync"
        ? { id: extensionId, extensionPath }
        : undefined
  },
  workspace: {
    rootPath: undefined,
    getConfiguration: (_section?: string) => ({
      get: (_key: string, defaultValue?: any) => defaultValue,
      has: (_key: string) => false,
      update: (_key: string, _value: any) => Promise.resolve()
    }),
    onDidChangeConfiguration: () => disposable
  },
  window: {
    state: { focused: true },
    createOutputChannel: (name: string) => ({
      name,
      append: (_value: string) => undefined,
      appendLine: (_value: string) => undefined,
      clear: () => undefined,
      show: (_preserveFocus?: boolean) => undefined,
      dispose: () => undefined
    }),
    showInformationMessage: (..._args: any[]) => Promise.resolve(undefined),
    showWarningMessage: (..._args: any[]) => Promise.resolve(undefined),
    showErrorMessage: (..._args: any[]) => Promise.resolve(undefined),
    showQuickPick: (..._args: any[]) => Promise.resolve(undefined),
    showInputBox: (..._args: any[]) => Promise.resolve(undefined),
    showTextDocument: (..._args: any[]) => Promise.resolve(undefined),
    setStatusBarMessage: (..._args: any[]) => disposable
  },
  commands: {
    executeCommand: (..._args: any[]) => Promise.resolve(undefined),
    registerCommand: (_command: string, _handler: (..._args: any[]) => any) => ({
      dispose: () => undefined
    })
  },
  env: {
    openExternal: (_target: any) => Promise.resolve(true)
  },
  Uri: {
    file: (fsPath: string) => ({
      fsPath,
      scheme: "file",
      toString: () => fsPath
    }),
    parse: (value: string) => ({
      toString: () => value
    }),
    joinPath: (base: any, ..._paths: string[]) => base
  },
  ViewColumn: {
    One: 1
  }
};

const originalLoad = Module._load;

Module._load = function(request: string) {
  if (request === "vscode") {
    return vscodeStub;
  }
  return originalLoad.apply(this, arguments);
};