import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// The checks reach many modules, and each of them loads something from VS Code.
const unused = [
  ..."CallHierarchyIncomingCall CallHierarchyItem".split(" "),
  ..."CallHierarchyOutgoingCall CodeAction CodeActionKind".split(" "),
  ..."CodeActionTriggerKind CodeLens Color ColorInformation".split(" "),
  ..."ColorPresentation ColorThemeKind CompletionItem".split(" "),
  ..."CompletionItemKind DocumentHighlight DocumentHighlightKind".split(" "),
  ..."DocumentLink DocumentSymbol env extensions FileChangeType".split(" "),
  ..."ProgressLocation QuickPickItemKind RelativePattern".split(" "),
  ..."Selection SelectionRange SemanticTokensBuilder".split(" "),
  ..."SemanticTokensLegend SnippetString SnippetTextEdit".split(" "),
  ..."SymbolInformation SymbolKind TabInputText TabInputTextDiff".split(" "),
  ..."TextEdit TextEditorRevealType UIKind WorkspaceEdit".split(" "),
];
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  const idle = () => ({dispose() {}});
  const quiet = (own) => new Proxy(own, {get: (all, name) => all[name] ?? idle});
  export const DiagnosticSeverity = {Error: 0, Warning: 1, Information: 2, Hint: 3};
  export const DiagnosticTag = {Unnecessary: 1};
  export const FileType = {File: 1, Directory: 2};
  export class FileSystemError extends Error {}
  export class Disposable {
    constructor(dispose) {this.dispose = dispose}
    static from() {return idle()}
  }
  export class Position {
    constructor(line, character) {Object.assign(this, {line, character})}
  }
  export class Range {
    constructor(...ends) {
      const [start, end] = ends.length === 4
        ? [new Position(ends[0], ends[1]), new Position(ends[2], ends[3])]
        : ends;
      Object.assign(this, {start, end});
    }
    contains({line, character}) {
      return this.start.line === line && this.start.character <= character &&
        character <= this.end.character;
    }
  }
  export class Location {
    constructor(uri, range) {Object.assign(this, {uri, range})}
  }
  export class Diagnostic {
    constructor(range, message, severity) {
      Object.assign(this, {range, message, severity});
    }
  }
  export class MarkdownString {
    constructor(value = "") {this.value = value}
    appendMarkdown(text) {this.value += text; return this}
    appendText(text) {this.value += text; return this}
  }
  export class Hover {
    constructor(contents, range) {Object.assign(this, {contents, range})}
  }
  export class Uri {
    constructor(path) {Object.assign(this, {scheme: "file", authority: "", query: "", fragment: "", path})}
    static parse(text) {return text}
    static joinPath(uri, ...parts) {return new Uri([uri.path, ...parts].join("/"))}
    toString() {return "file://" + this.path}
  }
  export const published = new Map(), hovers = [];
  export const languages = quiet({
    createDiagnosticCollection: (name) => ({
      set(uri, issues) {published.set(name, issues)},
      delete() {published.delete(name)}, clear() {}, dispose() {},
    }),
    getDiagnostics: () => [],
    registerHoverProvider(_, provider) {hovers.push(provider); return idle()},
  });
  export const commands = quiet({});
  export const window = quiet({visibleTextEditors: [], tabGroups: quiet({all: []})});
  export const workspace = quiet({isTrusted: true, textDocuments: [], createFileSystemWatcher: () => quiet({})});
  ${unused.map((name) => `export class ${name} {static from() {}}`).join("\n")}
`);
const { hovers, published, workspace, Position, Uri } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerConfiguration } =
  await import("../../../src/editor/configuration/configuration-editor.ts");
hooks.deregister();

type Options = Parameters<typeof registerConfiguration>[2];

const folder = { uri: new Uri("/config"), name: "config", index: 0 };
workspace.workspaceFolders = [folder];
workspace.getWorkspaceFolder = () => folder;
workspace.getConfiguration = () => ({
  get: (_: string, fallback: unknown) => fallback,
});

function editor(files: Record<string, string>, open: string, home?: object) {
  let text = files[open];
  const doc = {
    uri: Uri.joinPath(folder.uri, open),
    version: 1,
    isClosed: false,
    languageId: "spook-yaml",
    getText: () => text,
    positionAt(offset: number) {
      const before = text.slice(0, offset).split("\n");
      return new Position(before.length - 1, before.at(-1)!.length);
    },
    offsetAt: ({ line, character }: { line: number; character: number }) =>
      text.split("\n").slice(0, line).join("\n").length +
      (line && 1) +
      character,
  };
  workspace.textDocuments = [doc];
  const paths = Object.keys(files);
  const pathOf = (uri: { path: string }) =>
    uri.path.slice(folder.uri.path.length + 1);
  workspace.fs = {
    stat: async () => ({ type: 1, size: 1 }),
    readFile: async (uri: { path: string }) =>
      new TextEncoder().encode(files[pathOf(uri)]),
    async readDirectory(uri: { path: string }) {
      const parent = pathOf(uri) && pathOf(uri) + "/";
      const names = new Map<string, number>();
      for (const path of paths) {
        if (!path.startsWith(parent)) continue;
        const [name, ...rest] = path.slice(parent.length).split("/");
        names.set(name, rest.length ? 2 : 1);
      }
      return [...names];
    },
  };

  published.clear();
  hovers.length = 0;
  const subscriptions: { dispose(): void }[] = [];
  const { recheck } = registerConfiguration(
    { subscriptions } as unknown as Parameters<typeof registerConfiguration>[0],
    undefined,
    {
      live: async () => home && { data: home, current: () => true },
    } as unknown as Options,
  );
  async function settled() {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return (published.get("spook.includes") ?? []).map(
      ({ range, severity, code, message, source }: any) => {
        assert.equal(source, "Spook");
        const { line, character } = range.start;
        return [
          line + 1 + ":" + (character + 1),
          ["error", "warning", "information", "hint"][severity],
          code?.value ?? code ?? message,
        ].join(" ");
      },
    );
  }
  return {
    recheck,
    async hover(line: number, character: number) {
      const position = new Position(line, character);
      for (const provider of hovers) {
        const hover = await provider.provideHover(doc, position, {});
        if (hover) return hover.contents.value;
      }
    },
    settled,
    type(next: string) {
      text = next;
      doc.version++;
    },
    dispose: () => subscriptions.forEach((item) => item.dispose()),
  };
}

// The home still accepts one of these, and stopped accepting the other.
const home = (imports: () => Promise<Set<string>> = async () => new Set()) => ({
  homeAssistantVersion: "2026.5.0",
  importedDomains: imports,
  observeImports: () => () => {},
});

const everything = `homeassistant:
  packages: !include_dir_named packages
nest:
  client_id: !secret
  client_secret: !secret unknown
abode: {}
notify:
  - platform: telegram
sensor: !include missing.yaml
light: !include
rest_command:
  porch:
    urlx: http://example.com
input_number:
  volume:
    min: 10
    max: 1
template:
  - triger: []
automation:
  - alias: &name Porch
    use_blueprint:
      path: gone.yaml
`;
const files = {
  "configuration.yaml": everything,
  "packages/broken.yaml": "script: [1\n",
  "secrets.yaml": "known: 1\n",
};

test("one file shows what every check has to say", async () => {
  const { recheck, settled, hover, dispose } = editor(
    files,
    "configuration.yaml",
    home(),
  );
  recheck();
  assert.deepEqual(await settled(), [
    "9:18 warning Include target not found or unavailable.",
    "10:8 error include.missing-path",
    "4:14 error secret.missing-key",
    "2:32 error include.invalid",
    "21:12 hint anchor.unused",
    "6:1 error configuration.migrated",
    "8:5 warning configuration.deprecated",
    "19:5 error template.configuration",
    "13:5 warning configuration.integration",
    "17:10 warning Set max greater than min.",
    "5:26 warning unknown-secret-key",
    "23:13 warning Blueprint not found in this configuration.",
  ]);
  assert.match(await hover(5, 1), /^\[Home Assistant 2021\.8 release notes\]/);
  assert.match(
    await hover(7, 5),
    /^\[Home Assistant 2026\.11 .*\n\nDeprecation · \[Home Assistant 2025\.11 /,
  );
  dispose();
});

test("a file with automations shows what is wrong in each of them", async () => {
  const text = `- alias: &name Porch
  description: *nobody
- triggers:
    - platform: state
      entity_id: light.hall
      to: on
  conditions:
    - condition: trigger
      id: gone
  actions:
    - delay: {minuts: 5}
`;
  const inAutomations = [
    "11:15 error duration.unit",
    "6:11 warning yaml.quotes",
    "9:11 warning unknown-trigger-id",
  ];
  for (const [given, expected] of [
    [
      text,
      [
        "2:16 error alias.reference",
        "1:10 hint anchor.unused",
        ...inAutomations,
      ],
    ],
    [
      text.replace("*nobody", "Hall").replace("&name ", ""),
      [...inAutomations, "4:7 warning trigger_platform"],
    ],
  ] as const) {
    const { recheck, settled, dispose } = editor(
      {
        "configuration.yaml": "automation: !include automations.yaml\n",
        "automations.yaml": given,
      },
      "automations.yaml",
    );
    recheck();
    assert.deepEqual(await settled(), expected);
    dispose();
  }
});

test("a mistake in the YAML keeps every deeper check quiet", async () => {
  const { recheck, settled, dispose } = editor(
    { ...files, "configuration.yaml": everything + "broken: [1\n" },
    "configuration.yaml",
    home(),
  );
  recheck();
  assert.deepEqual(await settled(), [
    "9:18 warning Include target not found or unavailable.",
    "10:8 error include.missing-path",
    "4:14 error secret.missing-key",
    "2:32 error include.invalid",
    "24:11 error yaml.syntax",
    "5:26 warning unknown-secret-key",
  ]);
  dispose();
});

test("an answer about an older text shows nothing", async () => {
  let answer!: (imports: Set<string>) => void;
  const { recheck, settled, type, dispose } = editor(
    files,
    "configuration.yaml",
    home(() => new Promise((resolve) => (answer = resolve))),
  );
  recheck();
  await settled();
  type("abode: {}\n");
  answer(new Set());
  assert.deepEqual(await settled(), []);
  dispose();
});
