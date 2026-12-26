import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { ExtensionContext, TreeItem } from "vscode";

import { useDutch } from "../../dutch.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";
import { EventEmitter, Selection, type Uri } from "../../vscode.ts";
import { deferred, turns } from "../../wait-for.ts";

const vscode = fakeVscode();
const { registerDiagnostics } =
  await import("../../../src/editor/diagnostics/diagnostics.ts");

type Node = object;
type Provider = {
  getChildren(node?: Node): Node[] | Promise<Node[]>;
  getParent(node: Node): Node | undefined;
  getTreeItem(node: Node): TreeItem;
};
type Choice = { label: string; description?: string };

const listed = [
  { source: "core" },
  { source: "app:broken", name: "Broken", failed: true },
  { source: "app:mqtt", name: "Mosquitto broker", failed: false },
  { source: "supervisor" },
  { source: "host" },
  { source: "dns" },
  { source: "audio" },
  { source: "multicast" },
];

// A tab, with a window of ten lines on its text.
class FakeEditor {
  selection = new Selection(0, 0, 0, 0);
  top = 0;
  readonly document: ReturnType<typeof fakeDocument>;

  constructor(document: ReturnType<typeof fakeDocument>) {
    this.document = document;
  }

  get visibleRanges() {
    const last = Math.min(this.top + 9, this.document.lineCount - 1);
    return [{ start: { line: this.top }, end: { line: last } }];
  }

  revealRange(range: { start: { line: number } }, type: number) {
    const AtTop: number = vscode.TextEditorRevealType.AtTop;
    const { line } = range.start;
    const fits = Math.max(0, this.document.lineCount - 10);
    this.top = Math.min(type === AtTop ? line : Math.max(0, line - 9), fits);
  }

  get topLine() {
    return this.document.text.split("\n")[this.top];
  }
}

function fakeDocument(uri: Uri, text: string) {
  return {
    uri,
    text,
    isClosed: false,
    get lineCount() {
      return this.text.split("\n").length;
    },
    lineAt(line: number) {
      const { length } = this.text.split("\n")[line];
      return { range: new vscode.Range(line, 0, line, length) };
    },
    getText() {
      throw new Error("Nothing asks a tab for the whole log.");
    },
  };
}

function host(context: TestContext) {
  const requests: { type: string; fields?: Record<string, unknown> }[] = [];
  const answers = new Map<string, (fields?: any) => unknown>([
    ["repairs/list_issues", () => ({ issues: [] })],
    ["frontend/get_translations", () => ({ resources: {} })],
    ["system_log/list", () => []],
    ["spook/editor/log_list", () => ({ logs: listed })],
    ["spook/editor/log_read", () => ({ text: "one\ntwo", more: false })],
  ]);
  const messages: string[] = [];
  const contexts = new Map<string, unknown>();
  const editors: FakeEditor[] = [];
  const closed = new EventEmitter();
  const edited = new EventEmitter();
  const picked: { wanted?: string; choices: Choice[] } = { choices: [] };
  let content!: { provideTextDocumentContent(uri: Uri): string };
  let provider!: Provider;
  let visible = false;
  let visibility!: () => void;

  vscode.window.createTreeView = (
    _: string,
    options: { treeDataProvider: Provider },
  ) => {
    provider = options.treeDataProvider;
    return {
      get visible() {
        return visible;
      },
      onDidChangeVisibility(listener: () => void) {
        visibility = listener;
        return { dispose() {} };
      },
      dispose() {},
    };
  };
  vscode.window.visibleTextEditors = editors;
  vscode.window.showTextDocument = async (uri: Uri, options: object) => {
    assert.deepEqual(options, { preview: false });
    const key = uri.toString();
    let editor = editors.find(
      ({ document }) => document.uri.toString() === key,
    );
    if (!editor) {
      const text = content.provideTextDocumentContent(uri);
      editor = new FakeEditor(fakeDocument(uri, text));
      editors.push(editor);
    }
    vscode.window.activeTextEditor = editor;
    return editor;
  };
  const tell = async (message: string) => void messages.push(message);
  vscode.window.showInformationMessage = tell;
  vscode.window.showErrorMessage = tell;
  vscode.window.showQuickPick = async (choices: Choice[]) => {
    picked.choices = choices;
    return choices.find(({ label }) => label === picked.wanted);
  };
  Object.defineProperty(vscode.workspace, "textDocuments", {
    configurable: true,
    get: () => editors.map(({ document }) => document),
  });
  vscode.workspace.onDidCloseTextDocument = closed.event;
  vscode.workspace.onDidChangeTextDocument = edited.event;
  vscode.workspace.registerTextDocumentContentProvider = (
    scheme: string,
    given: typeof content & { onDidChange: EventEmitter<Uri>["event"] },
  ) => {
    assert.equal(scheme, "spook-log");
    content = given;
    return given.onDidChange((uri) => {
      const editor = editors.find(({ document }) => document.uri === uri);
      if (!editor) return;
      editor.document.text = content.provideTextDocumentContent(uri);
      edited.fire({ document: editor.document });
    });
  };
  vscode.commands.executeCommand = async (
    id: string,
    key: string,
    value: unknown,
  ) => {
    if (id === "setContext") contexts.set(key, value);
  };
  vscode.env.language = "en";

  const remote = (name = "one", capabilities = ["editor.logs"]) =>
    fakeRemote({
      name,
      home: `https://${name}.test/`,
      capabilities,
      async request(type: string, fields?: Record<string, unknown>) {
        requests.push({ type, fields });
        return answers.get(type)?.(fields);
      },
      subscribe: async () => () => {},
    });

  const subscriptions: ExtensionContext["subscriptions"] = [];
  const { update } = registerDiagnostics(
    { subscriptions } as ExtensionContext,
    async () => {},
    async () => {},
    () => {},
  );
  context.after(() => subscriptions.forEach((item) => item.dispose()));

  const children = async (node?: Node) => provider.getChildren(node);
  const describe = (node: Node) => provider.getTreeItem(node);
  return {
    update,
    remote,
    answers,
    messages,
    editors,
    picked,
    children,
    describe,
    provider: () => provider,
    asked: (type: string) =>
      requests.filter((request) => request.type === "spook/editor/" + type),
    async show(isVisible: boolean) {
      visible = isVisible;
      visibility();
      await turns();
    },
    command: (id: string, ...args: unknown[]) =>
      Promise.resolve(vscode.commands[id](...args)),
    async group() {
      const roots = await children();
      return roots.find((node) => describe(node).id === "allLogs");
    },
    async rows() {
      const group = await this.group();
      assert.ok(group);
      return children(group);
    },
    // What VS Code does when a row is selected.
    async select(label: string) {
      for (const node of await this.rows()) {
        const { command, label: name } = describe(node);
        if (name === label && command)
          await this.command(command.command, ...(command.arguments ?? []));
      }
    },
    text: (editor = editors[0]) => editor.document.text,
    earlier: () => contexts.get("spook.logsWithEarlier"),
    restored: (uri: Uri) => content.provideTextDocumentContent(uri),
    close(editor: FakeEditor, isClosed = true) {
      editor.document.isClosed = isClosed;
      if (isClosed) editors.splice(editors.indexOf(editor), 1);
      closed.fire(editor.document);
    },
  };
}

// A home with the view on screen.
async function connected(context: TestContext) {
  const h = host(context);
  const home = h.remote();
  h.update(home);
  await h.show(true);
  return { ...h, home };
}

const numbered = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => `line ${from + index}`).join(
    "\n",
  );

test("nothing asks for a log before the person opens the group", async (context) => {
  const h = await connected(context);
  const group = await h.group();
  assert.ok(group);
  assert.deepEqual(
    [h.describe(group).label, h.describe(group).collapsibleState],
    ["All Logs", vscode.TreeItemCollapsibleState.Collapsed],
  );
  assert.equal(h.asked("log_list").length, 0);

  const rows = (await h.children(group)).map(h.describe);
  assert.deepEqual(
    rows.map(({ label, description }) => [label, description]),
    [
      ["Home Assistant", undefined],
      ["Broken", "Stopped with an error"],
      ["Mosquitto broker", undefined],
      ["Supervisor", undefined],
      ["Host", undefined],
      ["More…", undefined],
    ],
  );
  assert.equal(
    rows[1].accessibilityInformation?.label,
    "Broken, Stopped with an error",
  );
  const more = (await h.children(group)).at(-1)!;
  const rare = await h.children(more);
  assert.deepEqual(
    rare.map((node) => h.describe(node).label),
    ["DNS", "Audio", "Multicast"],
  );
  assert.equal(h.provider().getParent(rare[0]), more);
  assert.equal(h.provider().getParent(more), group);
  assert.equal(h.asked("log_list").length, 1);
  assert.equal(h.asked("log_read").length, 0);
});

test("only the person makes Spook ask for the list again", async (context) => {
  const h = await connected(context);
  await h.rows();
  await h.show(false);
  await h.show(true);
  assert.equal((await h.rows()).length, 6);
  assert.equal(h.asked("log_list").length, 1);

  await h.command("spook.refreshDiagnostics");
  assert.equal(h.asked("log_list").length, 1);
  await h.rows();
  assert.equal(h.asked("log_list").length, 2);

  h.update(h.remote("two"));
  await turns();
  await h.rows();
  assert.equal(h.asked("log_list").length, 3);
});

test("the group is not there with a filter on, or with an older Spook", async (context) => {
  const h = await connected(context);
  h.picked.wanted = "Show ignored repairs";
  await h.command("spook.filterDiagnostics");
  assert.equal(await h.group(), undefined);

  h.update(h.remote("old", []));
  await turns();
  assert.equal((await h.children()).length, 2);
  assert.equal(await h.group(), undefined);
  await h.command("spook.openLog");
  assert.deepEqual(h.messages, [
    "This needs a newer Spook in Home Assistant: opening logs.",
  ]);
  assert.equal(h.asked("log_list").length, 0);
});

test("a log that is not there says why", async (context) => {
  const h = await connected(context);
  const reason =
    "Home Assistant does not write a log file, because HA_DISABLE_LOG_FILE is set.";
  h.answers.set("spook/editor/log_list", () => ({
    logs: [
      { source: "core", missing: "disabled" },
      { source: "apps", missing: "slow" },
      { source: "later", missing: "later" },
    ],
  }));
  const rows = (await h.rows()).map(h.describe);
  assert.deepEqual(
    rows.map(({ label, description, command }) => [
      label,
      description,
      command,
    ]),
    [
      ["Home Assistant", reason, undefined],
      ["Apps", "This takes too long. Try again later.", undefined],
    ],
  );
  assert.equal(
    rows[0].accessibilityInformation?.label,
    "Home Assistant, " + reason,
  );

  h.picked.wanted = "Home Assistant";
  await h.command("spook.openLog");
  assert.deepEqual(h.messages, [reason]);
  assert.equal(h.asked("log_read").length, 0);
});

test("a list that does not come is a row with the reason, and asked for again", async (context) => {
  const h = await connected(context);
  h.answers.set("spook/editor/log_list", () => {
    throw new Error("The connection is gone.");
  });
  const [row, ...more] = await h.rows();
  assert.equal(more.length, 0);
  assert.equal(h.describe(row).description, "The connection is gone.");

  h.answers.set("spook/editor/log_list", () => ({ logs: listed }));
  assert.equal((await h.rows()).length, 6);
});

test("the list of the home before never gets below the next one", async (context) => {
  const h = await connected(context);
  const answer = deferred<unknown>();
  h.answers.set("spook/editor/log_list", () => answer.promise);
  const rows = h.rows();
  await turns();
  h.update(h.remote("two"));
  answer.resolve({ logs: listed });
  assert.deepEqual(await rows, []);
});

test("a log opens at its end, without its secrets", async (context) => {
  const h = await connected(context);
  const lines = numbered(0, 2000).split("\n");
  lines[1998] = "​api_key=hunter2 is wrong";
  h.answers.set("spook/editor/log_read", () => ({
    text: lines.join("\n"),
    more: false,
  }));
  await h.select("Mosquitto broker");
  assert.deepEqual(h.asked("log_read")[0].fields, {
    source: "app:mqtt",
    earlier: false,
  });

  const [editor] = h.editors;
  assert.equal(editor.document.uri.path, "/Mosquitto broker.log");
  assert.ok(!editor.document.uri.toString().includes("one.test"));
  assert.equal(editor.document.lineCount, 2000);
  assert.ok(h.text().includes("\napi_key=[redacted] is wrong\n"));
  assert.equal(editor.selection.active.line, 1999);
  assert.equal(editor.top, 1990);
  assert.deepEqual(h.earlier(), []);
});

test("a name cannot make another address", async (context) => {
  const h = await connected(context);
  h.answers.set("spook/editor/log_list", () => ({
    logs: [{ source: "app:x", name: "../a\\b:$(x)" }],
  }));
  h.picked.wanted = "../a\\b:$ (x)";
  await h.command("spook.openLog");
  assert.equal(h.editors[0].document.uri.path, "/.. a b $(x).log");
});

test("the command has the same list, with the kinds of logs apart", async (context) => {
  const h = host(context);
  await h.command("spook.openLog");
  assert.deepEqual(h.messages, ["Connect to Home Assistant to open its logs."]);

  h.update(h.remote());
  h.picked.wanted = "Host";
  await h.command("spook.openLog");
  assert.deepEqual(
    h.picked.choices.map(({ label }) => label),
    [
      ["Home Assistant"],
      ["Apps", "Broken", "Mosquitto broker"],
      ["System", "Supervisor", "Host", "DNS", "Audio", "Multicast"],
    ].flat(),
  );
  assert.equal(h.picked.choices[2].description, "Stopped with an error");
  assert.equal(h.asked("log_read")[0].fields?.source, "host");
  assert.equal(h.editors.length, 1);
});

test("earlier lines come once, with the line that was first at the top", async (context) => {
  const h = await connected(context);
  h.answers.set("spook/editor/log_read", ({ earlier }) => ({
    text: numbered(earlier ? 0 : 500, 1000),
    more: !earlier,
  }));
  await h.select("Host");
  const [editor] = h.editors;
  const { uri } = editor.document;
  assert.ok(h.text().startsWith("[Earlier lines are not shown]\nline 500\n"));
  assert.deepEqual(h.earlier(), [uri.toString()]);

  await h.command("spook.loadEarlierLines", uri);
  assert.equal(editor.topLine, "line 500");
  assert.equal(editor.selection.active.line, 500);
  assert.ok(h.text().startsWith("line 0\n"));
  assert.deepEqual(h.earlier(), []);

  // A refresh does not take them away again.
  await h.command("spook.refreshLog", uri);
  await turns();
  assert.equal(h.asked("log_read").at(-1)?.fields?.earlier, true);
});

test("earlier lines that do not come can be asked for again", async (context) => {
  const h = await connected(context);
  h.answers.set("spook/editor/log_read", ({ earlier }) =>
    earlier ? { refused: "slow" } : { text: "one", more: true },
  );
  await h.select("Host");
  const before = h.text();
  await h.command("spook.loadEarlierLines", h.editors[0].document.uri);
  assert.deepEqual(h.messages, ["This takes too long. Try again later."]);
  assert.equal(h.text(), before);
  assert.equal((h.earlier() as string[]).length, 1);
});

test("the earlier lines go to where the log started, also when a line repeats", async (context) => {
  const h = await connected(context);
  const lines = Array.from({ length: 300 }, (_, index) =>
    index % 2 ? "again" : `line ${index}`,
  );
  h.answers.set("spook/editor/log_read", ({ earlier }) => ({
    text: lines.slice(earlier ? 0 : 201).join("\n"),
    more: !earlier,
  }));
  await h.select("Host");
  const [editor] = h.editors;
  await h.command("spook.loadEarlierLines", editor.document.uri);
  assert.equal(editor.top, 201);
});

test("a refresh goes to the end, also when there is nothing new", async (context) => {
  const h = await connected(context);
  let to = 100;
  h.answers.set("spook/editor/log_read", () => ({
    text: numbered(0, to),
    more: false,
  }));
  await h.select("Host");
  const [editor] = h.editors;
  for (const next of [100, 150]) {
    to = next;
    editor.top = 3;
    await h.command("spook.refreshLog", editor.document.uri);
    await turns();
    assert.equal(editor.document.lineCount, next);
    assert.equal(editor.top, next - 10);
    assert.equal(editor.selection.active.line, next - 1);
  }
});

test("a log is read once at a time", async (context) => {
  const h = await connected(context);
  await h.select("Host");
  const { uri } = h.editors[0].document;
  const answer = deferred<unknown>();
  h.answers.set("spook/editor/log_read", () => answer.promise);
  for (let count = 0; count < 10; count++)
    await h.command("spook.refreshLog", uri);
  assert.equal(h.asked("log_read").length, 2);

  answer.resolve({ text: "newer", more: false });
  await turns();
  assert.equal(h.text(), "newer");
  await h.command("spook.refreshLog", uri);
  assert.equal(h.asked("log_read").length, 3);
});

test("earlier lines come after a refresh that runs, and stay", async (context) => {
  const h = await connected(context);
  const answers = [deferred<unknown>(), deferred<unknown>()];
  h.answers.set("spook/editor/log_read", () => ({ text: "3", more: true }));
  await h.select("Host");
  const { uri } = h.editors[0].document;

  h.answers.set(
    "spook/editor/log_read",
    ({ earlier }) => answers[Number(earlier)].promise,
  );
  await h.command("spook.refreshLog", uri);
  const earlier = h.command("spook.loadEarlierLines", uri);
  const again = h.command("spook.loadEarlierLines", uri);
  await h.command("spook.refreshLog", uri);
  await turns();
  assert.equal(h.asked("log_read").length, 2);

  answers[0].resolve({ text: "3\n4", more: true });
  await turns();
  answers[1].resolve({ text: "1\n2\n3\n4", more: false });
  await Promise.all([earlier, again]);
  assert.deepEqual(
    h.asked("log_read").map(({ fields }) => fields?.earlier),
    [false, false, true],
  );
  assert.equal(h.text(), "1\n2\n3\n4");
});

test("the same log opens in the same tab, and one that closed is forgotten", async (context) => {
  const h = await connected(context);
  await Promise.all([h.select("Host"), h.select("Host")]);
  await h.select("Host");
  assert.equal(h.editors.length, 1);

  const [editor] = h.editors;
  const { uri } = editor.document;
  // Another language for the tab closes and opens it for VS Code.
  h.close(editor, false);
  assert.equal(h.restored(uri), "one\ntwo");
  h.close(editor);
  const again = "[Open this log again with “Spook: Open Log…”]";
  assert.equal(h.restored(uri), again);
  assert.deepEqual(h.earlier(), []);

  // The button of a tab from before a restart leads to the list.
  h.picked.wanted = "Host";
  await h.command("spook.refreshLog", uri);
  assert.equal(h.editors.length, 1);
  assert.notEqual(h.editors[0].document.uri.toString(), uri.toString());
});

test("a log of the home before is not on screen in the next one", async (context) => {
  const h = await connected(context);
  await h.select("Host");
  h.update(undefined);
  assert.equal(h.text(), "[Open this log again with “Spook: Open Log…”]");

  // An answer that is late, for a new tab and for one that is open.
  h.update(h.remote("two"));
  await turns();
  await h.select("Supervisor");
  const open = h.editors[1];
  const answer = deferred<unknown>();
  h.answers.set("spook/editor/log_read", () => answer.promise);
  const opening = h.select("Host");
  await h.command("spook.refreshLog", open.document.uri);
  await turns();
  h.update(h.remote("three"));
  answer.resolve({ text: "private", more: false });
  await opening;
  await turns();
  assert.equal(h.editors.length, 2);
  assert.ok(h.editors.every((editor) => !h.text(editor).includes("private")));
  assert.deepEqual(h.messages, []);
});

test("leaving a home while its tab opens leaves nothing in that tab", async (context) => {
  const h = await connected(context);
  const show = vscode.window.showTextDocument;
  vscode.window.showTextDocument = async (uri: Uri, options: object) => {
    // VS Code has the text, and no document yet that can hear of a change.
    const editor = await show(uri, options);
    h.editors.pop();
    h.update(undefined);
    h.editors.push(editor);
    return editor;
  };
  await h.select("Host");
  assert.equal(h.text(), "[Open this log again with “Spook: Open Log…”]");
});

test("a tab that does not open leaves no text behind", async (context) => {
  const h = await connected(context);
  let address!: Uri;
  vscode.window.showTextDocument = async (uri: Uri) => {
    address = uri;
    throw new Error("No tab.");
  };
  h.answers.set("spook/editor/log_read", () => ({ text: "one", more: true }));
  await h.select("Host");
  assert.deepEqual(h.messages, ["No tab."]);
  assert.equal(
    h.restored(address),
    "[Open this log again with “Spook: Open Log…”]",
  );
  assert.deepEqual(h.earlier(), []);
});

test("a row of the home before opens nothing", async (context) => {
  const h = await connected(context);
  const { command } = h.describe((await h.rows())[0]);
  h.update(h.remote("two"));
  await h.command("spook.openLog", ...(command?.arguments ?? []));
  assert.equal(h.asked("log_read").length, 0);
});

test("a log stays while the home is away, and says why it cannot be read", async (context) => {
  const h = await connected(context);
  await h.select("Host");
  h.update(undefined, { home: h.home.home, name: "one" } as never);
  await h.command("spook.refreshLog", h.editors[0].document.uri);
  await h.command("spook.openLog");
  assert.equal(h.text(), "one\ntwo");
  assert.deepEqual(
    h.messages,
    Array(2).fill("one is not connected. This works again when it is back."),
  );
  assert.equal(h.asked("log_read").length, 1);
});

test("a log that Home Assistant refuses opens no tab", async (context) => {
  const h = await connected(context);
  for (const [refused, message] of [
    ["unknown", "This log is not there anymore."],
    ["supervisor", "The Supervisor did not give an answer. Try again later."],
    ["later", "Home Assistant cannot open this log."],
  ]) {
    h.answers.set("spook/editor/log_read", () => ({ refused }));
    await h.select("Host");
    assert.equal(h.messages.pop(), message);
  }
  assert.equal(h.editors.length, 0);

  h.answers.set("spook/editor/log_read", () => ({ text: "", more: false }));
  await h.select("Host");
  assert.equal(h.text(), "[This log is empty]");
});

test("names and reasons are in the language of the editor", async (context) => {
  useDutch(context);
  const h = await connected(context);
  const rows = (await h.rows()).map((node) => h.describe(node).label);
  assert.deepEqual(rows.slice(-1), ["Meer…"]);
  const more = await h.children((await h.rows()).at(-1));
  assert.deepEqual(
    more.map((node) => h.describe(node).label),
    ["DNS", "Audio", "Multicast"],
  );

  const reasons = {
    disabled:
      "Home Assistant schrijft geen logbestand, omdat HA_DISABLE_LOG_FILE is ingesteld.",
    no_file: "Home Assistant heeft geen logbestand dat Spook kan lezen.",
    slow: "Dit duurt te lang. Probeer het later opnieuw.",
    supervisor: "De Supervisor gaf geen antwoord. Probeer het later opnieuw.",
    unknown: "Dit logboek is er niet meer.",
    later: "Home Assistant kan dit logboek niet openen.",
  };
  for (const [refused, message] of Object.entries(reasons)) {
    h.answers.set("spook/editor/log_read", () => ({ refused }));
    await h.select("Host");
    assert.equal(h.messages.pop(), message);
  }
});
