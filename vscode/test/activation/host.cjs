const assert = require("node:assert/strict");

const commands = new Map();
const views = new Set();
const providers = new Set();
const context = new Map();
const disposable = { dispose() {} };

// Startup runs without a workspace, editors or visible views. Only record
// contributions. Event listeners stay idle until the user opens a document.
function idle(members = {}) {
  return new Proxy(members, {
    get(target, key) {
      return key in target ? target[key] : () => disposable;
    },
  });
}

class Uri {
  static joinPath() {
    return new Uri();
  }
  static parse() {
    return new Uri();
  }
}
class Icon {
  constructor(id) {
    this.id = id;
  }
}
function store() {
  return {
    keys: () => [],
    get: (_, fallback) => fallback,
    update: async () => {},
  };
}

module.exports = {
  commands,
  views,
  providers,
  context,
  extensionContext: {
    subscriptions: [],
    extension: {
      id: "frenck.spook",
      packageJSON: require("../../package.json"),
    },
    extensionUri: new Uri(),
    workspaceState: store(),
    globalState: store(),
    secrets: idle(store()),
  },
  api: idle({
    extensions: idle({ getExtension: () => undefined }),
    Uri,
    SemanticTokensLegend: class {},
    ThemeIcon: Icon,
    MarkdownString: class {},
    ThemeColor: Icon,
    EventEmitter: class {
      event = () => disposable;
      fire() {}
      dispose() {}
    },
    McpHttpServerDefinition: class {},
    lm: {
      registerMcpServerDefinitionProvider(id) {
        providers.add(id);
        return disposable;
      },
    },
    commands: {
      registerCommand(id, handler) {
        assert(!commands.has(id), id);
        commands.set(id, handler);
        return disposable;
      },
      async executeCommand(command, key, value) {
        if (command === "setContext") context.set(key, value);
      },
    },
    workspace: idle({
      workspaceFolders: [],
      textDocuments: [],
      isTrusted: true,
      getConfiguration: store,
      createFileSystemWatcher: () => idle(),
    }),
    window: idle({
      tabGroups: idle({ all: [] }),
      activeTextEditor: undefined,
      visibleTextEditors: [],
      activeColorTheme: { kind: 1 },
      state: { focused: true },
      registerWebviewViewProvider(id) {
        assert(!views.has(id), id);
        views.add(id);
        return disposable;
      },
      createTreeView(id) {
        assert(!views.has(id), id);
        views.add(id);
        return idle({ visible: false });
      },
      createStatusBarItem: () => idle(),
      createOutputChannel: () => idle({ info() {}, warn() {} }),
    }),
    languages: idle({
      createDiagnosticCollection: () => idle(),
      createLanguageStatusItem: () => idle(),
    }),
    env: idle({ language: "en" }),
    Disposable: class {
      constructor(dispose) {
        this.dispose = dispose;
      }
      static from() {
        return disposable;
      }
    },
    DocumentDropOrPasteEditKind: {
      Empty: { append: (...parts) => ({ value: parts.join(".") }) },
    },
    CodeActionKind: idle({
      QuickFix: {
        append() {
          return {};
        },
      },
    }),
  }),
};
