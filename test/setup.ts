/**
 * Mocha bootstrap for running the unit tests outside the VS Code
 * extension host. It hooks the module loader so that `require("vscode")`
 * resolves to a minimal stub instead of failing, and presets the
 * localization environment that src/localize.ts reads at load time.
 *
 * Loaded via `mocha --require ./out/test/setup.js`.
 */

process.env.VSCODE_NLS_CONFIG =
  process.env.VSCODE_NLS_CONFIG || '{"locale":"en"}';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const Module = require("module");

const outputChannel = {
  appendLine: (_message: string) => undefined,
  append: (_message: string) => undefined,
  clear: () => undefined,
  show: () => undefined,
  hide: () => undefined,
  dispose: () => undefined
};

const disposable = { dispose: () => undefined };

export const vscodeStub = {
  version: "1.45.0",
  extensions: {
    all: [],
    getExtension: (_extensionId: string) => ({
      extensionPath: process.cwd(),
      packageJSON: { version: "3.4.4", isBuiltin: false },
      isActive: true
    }),
    onDidChange: (_listener: unknown) => disposable
  },
  workspace: {
    getConfiguration: (_section?: string) => ({
      get: (_key: string, defaultValue?: unknown) => defaultValue,
      update: async (_key: string, _value: unknown) => undefined,
      has: (_key: string) => false,
      inspect: (_key: string) => undefined
    }),
    getWorkspaceFolder: (_uri: unknown) => undefined,
    onDidChangeConfiguration: (_listener: unknown) => disposable,
    onDidChangeWorkspaceFolders: (_listener: unknown) => disposable,
    rootPath: undefined,
    fs: {
      readFile: async (_uri: unknown) => Buffer.from(""),
      writeFile: async (_uri: unknown, _content: unknown) => undefined
    }
  },
  window: {
    setStatusBarMessage: (_message: string, _ttl?: number) => disposable,
    showInformationMessage: async (..._args: unknown[]) => undefined,
    showErrorMessage: async (..._args: unknown[]) => undefined,
    showWarningMessage: async (..._args: unknown[]) => undefined,
    showInputBox: async (_options?: unknown) => undefined,
    showQuickPick: async (_items: unknown, _options?: unknown) => undefined,
    showOpenDialog: async (_options?: unknown) => undefined,
    createOutputChannel: (_name: string) => outputChannel,
    createWebViewPanel: () => undefined,
    createWebviewPanel: () => ({
      webview: {
        html: "",
        onDidReceiveMessage: (_listener: unknown) => disposable
      },
      onDidDispose: (_listener: unknown) => disposable,
      reveal: () => undefined,
      dispose: () => undefined
    }),
    activeTextEditor: undefined,
    onDidChangeTextEditorSelection: (_listener: unknown) => disposable,
    state: { focused: false }
  },
  commands: {
    executeCommand: async (..._args: unknown[]) => undefined,
    registerCommand: (_command: string, _callback: unknown) => disposable
  },
  env: {
    language: "en",
    sessionId: "test-session",
    machineId: "test-machine",
    openExternal: async (_uri: unknown) => undefined
  },
  Uri: {
    file: (fsPath: string) => ({
      fsPath,
      scheme: "file",
      toString: () => fsPath,
      with: (_change: unknown) => ({ toString: () => fsPath })
    }),
    parse: (value: string) => ({
      toString: () => value,
      scheme: "http",
      path: value,
      with: (_change: unknown) => ({ toString: () => value })
    })
  },
  ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  ProgressLocation: { SourceControl: 2, Window: 10, Notification: 15 },
  EventEmitter: class {
    public event = (_listener: unknown) => disposable;
    public fire(_data?: unknown) {
      return true;
    }
    public dispose() {
      return undefined;
    }
  },
  Disposable: class {
    public dispose() {
      return undefined;
    }
  },
  TreeItem: class {
    public label: string;
    constructor(label?: string) {
      this.label = label;
    }
  }
};

const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "vscode") {
    return vscodeStub;
  }
  return originalLoad.call(this, request, parent, isMain);
};