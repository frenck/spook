import assert from "node:assert/strict";
import test from "node:test";

import type {
  CodeLens,
  ExtensionContext,
  l10n,
  TextDocument,
  Uri,
} from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import { initializeTranslations } from "../../../src/i18n.ts";
import { fakeVscode } from "../../fake-vscode.ts";

const {
  commands,
  languages,
  TabInputText,
  TabInputTextDiff,
  window,
  workspace,
} = fakeVscode();
const hear = (events: any, name: string) => (listener: unknown) => {
  events[name] = listener;
};
Object.assign(commands, {
  registered: {},
  registerCommand(name: string, run: unknown) {
    commands.registered[name] = run;
  },
  async executeCommand(name: string, key: string, value: unknown) {
    if (name === "setContext") commands.context[key] = value;
    else commands.executed.push(name);
  },
});
Object.assign(languages, {
  registerCodeLensProvider(_: unknown, provider: unknown) {
    languages.lenses = provider;
  },
  async setTextDocumentLanguage(_: unknown, id: string) {
    languages.set.push(id);
  },
});
Object.assign(window, {
  tabGroups: { onDidChangeTabs: hear(window, "tabs") },
  createStatusBarItem: () =>
    (window.status = {
      visible: false,
      show() {
        this.visible = true;
      },
      hide() {
        this.visible = false;
      },
    }),
  onDidChangeActiveTextEditor: hear(window, "activated"),
  showInformationMessage: (text: string) => window.messages.push(text),
});
Object.assign(workspace, {
  registerFileSystemProvider(_: string, provider: unknown) {
    workspace.files = provider;
  },
  onDidOpenTextDocument: hear(workspace, "opened"),
  onWillSaveTextDocument: hear(workspace, "saving"),
});
const { allPass, practiceUri, registerPractice } =
  await import("../../../src/editor/practice/practice.ts");
const { practiceText } =
  await import("../../../src/editor/practice/hallway.ts");

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const fixed = () => practiceText().replace("above: 20", "below: 20");

function host() {
  Object.assign(commands, { executed: [], context: {} });
  languages.set = [];
  window.messages = [];
  window.activeTextEditor = undefined;
  window.tabGroups.all = [{ tabs: [] }];

  const state: { connected?: Remote; runs: string[] } = { runs: [] };
  registerPractice(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => state.connected,
    async (remote, { run }) => {
      state.runs.push(remote.home + " " + run.outcome);
    },
    (uri) => uri.scheme === "spook-trace" && uri.authority === "practice",
  );
  const uri = practiceUri();
  const stored = () => decoder.decode(workspace.files.readFile(uri));

  const editors: {
    document: TextDocument;
    selection?: { start: number };
  }[] = [];
  workspace.openTextDocument = async (asked: Uri) => ({
    uri: asked,
    getText: stored,
    lineAt: (line: number) => ({ range: { start: line } }),
  });
  window.showTextDocument = async (document: TextDocument) => {
    const editor = { document };
    editors.push(editor);
    window.tabGroups.all = [{ tabs: [{ input: new TabInputText(uri) }] }];
    return editor;
  };
  function close() {
    window.tabGroups.all = [{ tabs: [] }];
    window.tabs({ closed: [{}] });
  }

  return {
    state,
    uri,
    stored,
    editors,
    close,
    commandsAbove: (text: string) =>
      languages.lenses
        .provideCodeLenses({ getText: () => text })
        .map(({ command }: CodeLens) => command?.command),
    open: () => commands.registered["spook.tryHallway"](),
  };
}

test("the tab says that it is practice and the cursor waits at the condition", async () => {
  const h = host();
  assert.equal(h.uri.path, "/Practice · Hallway lighting.yaml");

  await h.open();
  const line = h.editors[0].selection!.start;
  assert.match(practiceText().split("\n")[line], /condition: numeric_state/);

  // Asking again shows the same tab, and leaves the cursor where it is.
  await h.open();
  assert.equal(h.editors[1].selection, undefined);
});

test("closing the tab forgets the edits, and opening again starts fresh", async () => {
  const h = host();
  await h.open();
  workspace.files.writeFile(h.uri, encoder.encode(fixed()));
  assert.equal(h.stored(), fixed());
  const before = workspace.files.stat(h.uri).mtime;

  // Another tab that closes, or a comparison that is still open, ends nothing.
  window.tabs({ closed: [{}] });
  assert.equal(h.stored(), fixed());
  window.tabGroups.all = [
    { tabs: [{ input: new TabInputTextDiff(undefined, h.uri) }] },
  ];
  window.tabs({ closed: [{}] });
  assert.equal(h.stored(), fixed());

  h.close();
  assert.equal(h.stored(), practiceText());
  assert.ok(workspace.files.stat(h.uri).mtime > before);
  assert.deepEqual(h.commandsAbove(practiceText()), ["spook.openPracticeRun"]);
});

test("the practice file is only made when somebody reads it", (t) => {
  const said: string[] = [];
  const translate = (say: (text: string) => string) =>
    initializeTranslations("en", { t: say } as unknown as typeof l10n);
  translate((text) => (said.push(text), text));
  t.after(() => translate((text) => text));
  const made = () => said.some((text) => /The hallway is at 12 lx/.test(text));

  const h = host();
  // Every tab that closes looks whether the practice one is still there.
  h.close();
  assert.equal(made(), false);

  const { size } = workspace.files.stat(h.uri);
  assert.equal(made(), true);
  assert.equal(size, workspace.files.readFile(h.uri).length);
});

test("there is one practice document, and nothing else to make or remove", () => {
  const { uri } = host();
  const other = { ...uri, path: "/other.yaml" };
  const { files } = workspace;
  assert.throws(() => files.readFile(other), { code: "FileNotFound" });
  assert.throws(() => files.writeFile(other, new Uint8Array()), {
    code: "FileNotFound",
  });
  const refused = { code: "NoPermissions" };
  assert.throws(() => files.delete(uri), refused);
  assert.throws(() => files.rename(uri, other), refused);
  assert.throws(() => files.createDirectory(other), refused);
});

test("saving says that nothing was saved, and Auto Save says nothing", () => {
  const h = host();
  workspace.saving({ document: { uri: h.uri }, reason: 2 });
  workspace.saving({ document: { uri: { scheme: "spook" } }, reason: 1 });
  assert.deepEqual(window.messages, []);

  workspace.saving({ document: { uri: h.uri }, reason: 1 });
  assert.deepEqual(window.messages, [
    "This is practice. Nothing was saved, not in a home and not on this computer.",
  ]);
});

test("only a condition that passes leads to your own home", () => {
  const h = host();
  const run = "spook.openPracticeRun";
  assert.deepEqual(h.commandsAbove(practiceText()), [run]);
  assert.deepEqual(h.commandsAbove(fixed()), [run, "spook.connect"]);

  // Halfway through a line it stays where it was.
  assert.deepEqual(h.commandsAbove("conditions: ["), [run, "spook.connect"]);
  assert.deepEqual(h.commandsAbove(practiceText()), [run]);

  // Somebody with a connection has a home already.
  h.state.connected = { home: "home" } as Remote;
  assert.deepEqual(h.commandsAbove(fixed()), [run, "spook.openAutomation"]);
});

test("no condition, or one this home cannot decide, is not a pass", () => {
  assert.equal(allPass(fixed()), true);
  assert.equal(allPass(practiceText()), false);
  assert.equal(allPass("triggers: []"), false);
  assert.equal(allPass(fixed() + "\nconditions: ["), undefined);
  assert.equal(
    allPass(fixed().replace("sensor.hallway_illuminance", "sensor.kitchen")),
    false,
  );
});

test("the run and the next step are also in the menu of the status bar", async () => {
  const h = host();
  const offered: string[][] = [];
  let picked = 0;
  window.showQuickPick = async (items: { label: string }[]) => {
    offered.push(items.map(({ label }) => label));
    return items[picked];
  };

  assert.equal(window.status.command, "spook.practiceMenu");
  const menu = commands.registered["spook.practiceMenu"];
  await menu();
  picked = 1;
  await menu();
  h.state.connected = { home: "home" } as Remote;
  await menu();
  picked = -1;
  await menu();

  assert.deepEqual(offered.slice(0, 3), [
    ["Open Recorded Run", "Connect to Home Assistant"],
    ["Open Recorded Run", "Connect to Home Assistant"],
    ["Open Recorded Run", "Open Automation…"],
  ]);
  assert.deepEqual(commands.executed, [
    "spook.openPracticeRun",
    "spook.connect",
    "spook.openAutomation",
  ]);

  await commands.registered["spook.openPracticeRun"]();
  assert.deepEqual(h.state.runs, ["practice Conditions not met"]);
});

test("the status bar says practice at the document and its run, and nowhere else", () => {
  const h = host();
  const shown = (uri?: object) => {
    window.activeTextEditor = uri && { document: { uri } };
    window.activated();
    assert.equal(!!commands.context["spook.practice"], window.status.visible);
    return window.status.visible;
  };

  assert.equal(shown(), false);
  assert.equal(shown(h.uri), true);
  assert.equal(shown({ scheme: "spook" }), false);
  assert.equal(shown({ scheme: "spook-trace", authority: "practice" }), true);
  assert.equal(shown({ scheme: "spook-trace", authority: "home" }), false);
});

test("the document gets the language of the real editor once", () => {
  const h = host();
  const doc = { uri: h.uri };
  workspace.opened(doc);
  workspace.opened(doc);
  workspace.opened({ uri: { scheme: "file" } });
  assert.deepEqual(languages.set, ["spook-yaml"]);
});
