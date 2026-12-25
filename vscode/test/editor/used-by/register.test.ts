import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export class EventEmitter {
    listeners = new Set();
    event = (listener) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
    fire(value) { for (const listener of [...this.listeners]) listener(value); }
    dispose() { this.listeners.clear(); }
  }
  export class Range {
    constructor(startLine, startCharacter, endLine, endCharacter) {
      const both = typeof startLine === "object";
      this.start = both ? startLine : { line: startLine, character: startCharacter };
      this.end = both ? startCharacter : { line: endLine, character: endCharacter };
    }
  }
  export class CodeLens { constructor(range, command) { Object.assign(this, { range, command }); } }
  export class Diagnostic { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } }
  export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2 };
  export const QuickPickItemKind = { Separator: -1 };
  export const TextDocumentSaveReason = { Manual: 1, AfterDelay: 2 };
  export const FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error {
    constructor(code) { super(code); this.code = code; }
  }
  export class Uri {
    static parse(text) {
      const [, scheme, path] = /^([^:]+):(.*)$/.exec(text);
      return new Uri(scheme, path);
    }
    static joinPath({ scheme, path }, ...names) {
      return new Uri(scheme, [path, ...names].join("/"));
    }
    query = ""; fragment = ""; authority = "";
    constructor(scheme, path) { this.scheme = scheme; this.path = path; }
    toString() { return this.scheme + ":" + this.path; }
  }
  export const events = {
    open: new EventEmitter(), change: new EventEmitter(), willSave: new EventEmitter(),
    save: new EventEmitter(), close: new EventEmitter(), visible: new EventEmitter(),
    other: new EventEmitter(),
  };
  export const published = new Map();
  export const provider = {};
  export const registered = new Map();
  export const pickers = [];
  export const executed = [];
  export const settings = { askHome: true };
  export const commands = {
    registerCommand(name, run) { registered.set(name, run); return { dispose() {} }; },
    executeCommand: async (name) => { executed.push(name); },
  };
  export const languages = {
    createDiagnosticCollection: () => ({
      set: (uri, items) => published.set(uri.toString(), items),
      delete: (uri) => published.delete(uri.toString()),
      clear: () => published.clear(),
      dispose() {},
    }),
    registerCodeLensProvider(selector, item) { provider.item = item; return { dispose() {} }; },
  };
  export const workspace = {
    isTrusted: true, textDocuments: [], workspaceFolders: [], fs: {},
    getConfiguration: () => ({ get: (name) => settings[name] }),
    getWorkspaceFolder: (uri) =>
      workspace.workspaceFolders.find((folder) => uri.path.startsWith(folder.uri.path + "/")),
    createFileSystemWatcher: () => ({
      onDidCreate: events.other.event, onDidChange: events.other.event,
      onDidDelete: events.other.event, dispose() {},
    }),
    onDidOpenTextDocument: events.open.event,
    onDidChangeTextDocument: events.change.event,
    onWillSaveTextDocument: events.willSave.event,
    onDidSaveTextDocument: events.save.event,
    onDidCloseTextDocument: events.close.event,
    onDidChangeConfiguration: events.other.event,
  };
  export const window = {
    visibleTextEditors: [],
    onDidChangeVisibleTextEditors: events.visible.event,
    onDidChangeTextEditorSelection: events.other.event,
    onDidChangeActiveTextEditor: events.other.event,
    createQuickPick() {
      const accept = new EventEmitter(), hide = new EventEmitter();
      const picker = {
        items: [], activeItems: [], busy: false,
        onDidAccept: accept.event, onDidHide: hide.event,
        show() {}, hide: () => hide.fire(), dispose() {},
        choose(label) {
          picker.activeItems = [picker.items.find((item) => item.label.includes(label))];
          accept.fire();
        },
      };
      pickers.push(picker);
      return picker;
    },
  };
`);
const host = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { registerUsedBy } =
  await import("../../../src/editor/used-by/register.ts");
const { configurationProjects } =
  await import("../../../src/editor/configuration/workspace.ts");
hooks.deregister();

const { workspace, window, events, published, provider, Uri } = host;

function documentAt(address: string, text: string) {
  const at = (offset: number) => {
    const before = text.slice(0, offset).split("\n");
    return { line: before.length - 1, character: before.at(-1)!.length };
  };
  const doc = {
    uri: Uri.parse(address),
    version: 1,
    isDirty: false,
    isClosed: false,
    languageId: "yaml",
    getText: () => text,
    positionAt: at,
    // Replaces a piece of text, the way an editor tells about it.
    edit(old: string, next: string) {
      const start = text.indexOf(old);
      assert.ok(start >= 0, old);
      const range = new host.Range(at(start), at(start + old.length));
      text = text.slice(0, start) + next + text.slice(start + old.length);
      doc.version++;
      events.change.fire({
        document: doc,
        contentChanges: [{ range, text: next }],
      });
      // The first edit only makes a file dirty after it is told about.
      if (doc.isDirty) return;
      doc.isDirty = true;
      events.change.fire({ document: doc, contentChanges: [] });
    },
    // Something else wrote the file while nobody was editing it.
    reload(next: string) {
      const range = new host.Range(at(0), at(text.length));
      text = next;
      doc.version++;
      events.change.fire({
        document: doc,
        contentChanges: [{ range, text: next }],
      });
    },
    save(reason: number) {
      events.willSave.fire({ document: doc, reason });
      doc.isDirty = false;
      events.save.fire(doc);
    },
  };
  workspace.textDocuments.push(doc);
  window.visibleTextEditors.push({ document: doc });
  events.open.fire(doc);
  events.visible.fire();
  return doc;
}

type Doc = ReturnType<typeof documentAt>;

const evening = {
  kind: "automation",
  id: "automation.evening",
  key: "one",
  revision: "1",
  config: {
    alias: "Evening",
    actions: [{ action: "script.hall", data: { room: "hall" } }],
  },
};

function setUp(
  context: TestContext,
  files: Record<string, string> = {},
  scheme = "file",
) {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  workspace.textDocuments.length = window.visibleTextEditors.length = 0;
  published.clear();
  host.pickers.length = host.executed.length = 0;
  host.settings.askHome = true;
  const folder = { name: "config", uri: Uri.parse(scheme + ":/config") };
  workspace.workspaceFolders = Object.keys(files).length ? [folder] : [];
  const pathOf = ({ path }: { path: string }) =>
    path.replace(/^\/config\/?/, "");
  Object.assign(workspace.fs, {
    async readFile(uri: { path: string }) {
      const text = files[pathOf(uri)];
      if (text === undefined) throw new host.FileSystemError("FileNotFound");
      return new TextEncoder().encode(text);
    },
    stat: async (uri: { path: string }) => ({
      type: 1,
      size: files[pathOf(uri)].length,
    }),
    async readDirectory(uri: { path: string }) {
      const path = pathOf(uri);
      const prefix = path && path + "/";
      const names = new Map<string, number>();
      for (const file of Object.keys(files))
        if (file.startsWith(prefix)) {
          const [name, child] = file.slice(prefix.length).split("/");
          names.set(name, child ? 2 : 1);
        }
      if (!names.size) throw new host.FileSystemError("FileNotFound");
      return [...names];
    },
  });

  const house = {
    items: [evening] as object[],
    current: undefined as Remote | undefined,
    away: undefined as object | undefined,
    asked: 0,
    opened: [] as string[],
  };
  const drafts = new Map<string, Partial<Draft>>();
  const projects = configurationProjects();
  const usedBy = registerUsedBy({
    current: () => house.current,
    away: () => house.away as never,
    data: () => undefined,
    lookup: (uri) => drafts.get(uri.toString()) as Draft | undefined,
    projects,
    linked: () => !!house.current,
    open: async ({ name }) => void house.opened.push(name),
    macroCommand: { command: "try", title: () => "Try This Macro…" },
  });
  context.after(() => usedBy.dispose());
  // What the rest of the editor does with a change in a file.
  const listener = events.change.event(({ document }: { document: Doc }) => {
    if (document.uri.scheme === scheme)
      projects.edit(folder as never, document.uri);
  });
  context.after(() => listener.dispose());

  return {
    house,
    drafts,
    usedBy,
    connect(home = "home") {
      house.away = undefined;
      house.current = {
        home,
        address: home,
        name: "Home",
        client: {
          result: { capabilities: ["editor.search"] },
          async request(type: string) {
            house.asked++;
            return type === "spook/editor/ownership"
              ? []
              : { files: house.items, truncated: false };
          },
        },
      } as unknown as Remote;
      usedBy.changeHome(house.current, home);
    },
    drop() {
      house.current = undefined;
      house.away = { home: "home", name: "Home", state: "stopped", since: 0 };
      usedBy.changeHome(undefined, "home");
    },
    async lines(doc: Doc) {
      return (await provider.item.provideCodeLenses(doc)).map(
        ({
          range,
          command,
        }: {
          range: { start: { line: number } };
          command: { title: string };
        }) => range.start.line + " " + command.title,
      );
    },
    // Lets every wait and every answer go by.
    async settle(wait = 2500) {
      for (let turn = 0; turn < 6; turn++) {
        context.mock.timers.tick(turn ? 0 : wait);
        for (let step = 0; step < 60; step++)
          await new Promise((resolve) => setImmediate(resolve));
      }
    },
    script(text: string) {
      drafts.set("spook:/hall.yaml", {
        home: "home",
        kind: "script",
        key: "hall",
        ref: { kind: "script", id: "script.hall" },
        original: text,
        isNew: false,
      });
      return documentAt("spook:/hall.yaml", text);
    },
    messages: (doc: Doc) =>
      (published.get(doc.uri.toString()) ?? []).map(
        ({
          message,
          range,
        }: {
          message: string;
          range: { start: { line: number } };
        }) => range.start.line + " " + message,
      ),
  };
}

const script = "alias: Hall\nfields:\n  room: {}\nsequence: []\n";

test("the line is there before the answer, and stays in its place", async (context) => {
  const { connect, script: open, lines, settle, house } = setUp(context);
  let answer = () => {};
  connect();
  const { client } = house.current!;
  const request = client.request.bind(client) as (
    type: string,
  ) => Promise<unknown>;
  Object.assign(client, {
    async request(type: string) {
      await new Promise<void>((resolve) => (answer = resolve));
      return request(type);
    },
  });
  const doc = open(script);
  await lines(doc);
  await settle();
  assert.deepEqual(await lines(doc), ["0 Looking for who uses this…"]);
  for (let turn = 0; turn < 4; turn++) {
    answer();
    await settle();
  }
  assert.deepEqual(await lines(doc), ["0 Called by 1 automation"]);
});

test("a change that no longer fits warns by name, until it fits again", async (context) => {
  const { connect, script: open, lines, settle, messages } = setUp(context);
  connect();
  const doc = open(script);
  await settle();
  doc.edit("room", "area");
  assert.deepEqual(await lines(doc), ["0 Called by 1 automation"]);
  await settle();
  assert.deepEqual(await lines(doc), [
    "0 Called by 1 automation · 1 no longer fits",
  ]);
  assert.deepEqual(messages(doc), [
    "1 This script no longer takes “room”. Still sent by Evening.",
  ]);

  // Halfway a word, what was known stays.
  doc.edit("area: {}", "area: {");
  await settle();
  assert.deepEqual(await lines(doc), [
    "0 Called by 1 automation · 1 no longer fits",
  ]);
  doc.edit("area: {", "room: {}");
  await settle();
  assert.deepEqual(await lines(doc), ["0 Called by 1 automation"]);
  assert.deepEqual(messages(doc), []);
});

test("typing asks the home nothing", async (context) => {
  const { connect, script: open, settle, house } = setUp(context);
  connect();
  const doc = open(script);
  await settle();
  const before = house.asked;
  doc.edit("room", "area");
  await settle();
  assert.equal(house.asked, before);
});

test("a home that drops takes nothing away, another home takes it all", async (context) => {
  const { connect, drop, script: open, lines, settle, house } = setUp(context);
  connect();
  const doc = open(script);
  await settle();
  const before = await lines(doc);
  drop();
  assert.deepEqual(await lines(doc), before);
  await settle();
  assert.deepEqual(await lines(doc), before);
  const [lens] = await provider.item.provideCodeLenses(doc);
  assert.match(lens.command.tooltip, /This is how it was at/);

  house.items = [];
  connect();
  assert.deepEqual(await lines(doc), before);
  await settle();
  assert.deepEqual(await lines(doc), ["0 Nobody calls this script"]);

  connect("other");
  await settle();
  assert.deepEqual(await lines(doc), [
    "0 Could not read who calls this script",
  ]);
});

test("the home says something changed, and the count follows", async (context) => {
  const {
    connect,
    script: open,
    lines,
    settle,
    house,
    usedBy,
  } = setUp(context);
  connect();
  const doc = open(script);
  await settle();
  house.items = [evening, { ...evening, id: "automation.two", key: "two" }];
  const before = house.asked;
  for (let event = 0; event < 50; event++) usedBy.homeChanged();
  await settle();
  assert.deepEqual(await lines(doc), ["0 Called by 2 automations"]);
  assert.equal(house.asked - before, 2);
});

test("select the line to see them by name, and to go to one", async (context) => {
  const { connect, script: open, settle, house } = setUp(context);
  connect();
  const doc = open(script);
  await settle();
  doc.edit("room", "area");
  await settle();
  const [{ command }] = await provider.item.provideCodeLenses(doc);
  const selecting = host.registered.get(command.command)(...command.arguments);
  await settle();
  const [picker] = host.pickers;
  assert.equal(picker.title, "Called by 1 automation · 1 no longer fits");
  assert.equal(picker.busy, false);
  const labels = picker.items.map(({ label }: { label: string }) => label);
  assert.equal(labels[0], "$(warning) Evening");
  assert.match(picker.items[0].detail, /^Still gives “room”\./);
  assert.ok(
    labels.some((label: string) => /template is not counted/.test(label)),
  );
  // A note has something to say, and nowhere to go.
  picker.choose("template is not counted");
  picker.choose("Evening");
  await settle();
  await selecting;
  assert.deepEqual(house.opened, ["Evening"]);
});

test("a list of one home closes when another one comes", async (context) => {
  const { connect, script: open, settle, house } = setUp(context);
  connect();
  const doc = open(script);
  await settle();
  const [{ command }] = await provider.item.provideCodeLenses(doc);
  const selecting = host.registered.get(command.command)(...command.arguments);
  await settle();

  house.items = [];
  connect("other");
  host.pickers[0].choose("Evening");
  await settle();
  await selecting;
  assert.deepEqual(house.opened, []);
});

test("a check that goes wrong leaves the list as it was", async (context) => {
  const { connect, drafts, script: open, settle } = setUp(context);
  connect();
  const doc = open(script);
  await settle();
  const [{ command }] = await provider.item.provideCodeLenses(doc);
  drafts.get = () => {
    throw new Error("Cannot be read now");
  };
  const selecting = host.registered.get(command.command)(...command.arguments);
  await settle();
  const [picker] = host.pickers;
  assert.equal(picker.busy, false);
  assert.match(picker.items[0].label, /Evening/);
  picker.hide();
  await selecting;
});

const files = {
  "configuration.yaml":
    "automation: !include automations.yaml\nscript: !include scripts.yaml\n",
  "automations.yaml":
    "- id: file\n  alias: In a file\n  actions:\n    - action: script.hall\n      data: {room: x}\n",
  "scripts.yaml":
    "attic:\n  sequence: []\nhall:\n  fields:\n    room: {}\n  sequence: []\n",
};

test("without a connection a file only counts the files, and says so", async (context) => {
  // Somebody who is not an administrator never gets a connection either.
  const { lines, settle } = setUp(context, files);
  const doc = documentAt("file:/config/scripts.yaml", files["scripts.yaml"]);
  await settle();
  assert.deepEqual(await lines(doc), [
    "0 No callers found · only the files were counted",
    "2 Called by 1 automation · only the files were counted",
  ]);
});

test("a linked file counts the home too, unless somebody said not to ask", async (context) => {
  const { connect, drop, lines, settle, usedBy } = setUp(context, files);
  connect();
  const doc = documentAt("file:/config/scripts.yaml", files["scripts.yaml"]);
  await settle();
  const both = ["0 Nobody calls this script", "2 Called by 2 automations"];
  assert.deepEqual(await lines(doc), both);
  drop();
  await settle();
  assert.deepEqual(await lines(doc), both);
  connect();
  host.settings.askHome = false;
  usedBy.refresh();
  await settle();
  assert.deepEqual(
    (await lines(doc))[1],
    "2 Called by 1 automation · only the files were counted",
  );
});

test("a script of another home does not count the folder of this one", async (context) => {
  const { connect, script: open, lines, settle } = setUp(context, files);
  connect("other");
  const doc = open(script);
  await settle();
  assert.deepEqual(await lines(doc), [
    "0 Could not read who calls this script",
  ]);
});

test("the line moves along at once with a line above it", async (context) => {
  const { lines, settle } = setUp(context, files);
  const doc = documentAt("file:/config/scripts.yaml", files["scripts.yaml"]);
  await settle();
  doc.edit("  sequence: []\nhall", "  mode: single\n  sequence: []\nhall");
  assert.deepEqual(
    (await lines(doc)).map((line: string) => line.split(" ")[0]),
    ["0", "3"],
  );
});

test("a save after every pause keeps the warning, a save by somebody ends it", async (context) => {
  const { lines, settle, messages } = setUp(context, files);
  const doc = documentAt("file:/config/scripts.yaml", files["scripts.yaml"]);
  await settle();
  doc.edit("room", "area");
  await settle();
  assert.match((await lines(doc))[1], /1 no longer fits/);
  assert.equal(messages(doc).length, 1);
  doc.save(host.TextDocumentSaveReason.AfterDelay);
  await settle();
  assert.match((await lines(doc))[1], /1 no longer fits/);
  doc.save(host.TextDocumentSaveReason.Manual);
  await settle();
  assert.doesNotMatch((await lines(doc))[1], /no longer fits/);
  assert.deepEqual(messages(doc), []);
});

test("a file that changed on disk is not an edit of somebody", async (context) => {
  const { lines, settle } = setUp(context, files);
  const text = files["scripts.yaml"];
  const doc = documentAt("file:/config/scripts.yaml", text);
  await settle();
  doc.reload(text.replace("room", "area"));
  await settle();
  assert.doesNotMatch((await lines(doc))[1], /no longer fits/);

  // An edit counts from what is on disk now.
  doc.edit("area", "room");
  await settle();
  assert.doesNotMatch((await lines(doc))[1], /no longer fits/);
});

// A folder in the browser, or on another computer, has an address of its own.
test("a folder that is not on this computer warns as well", async (context) => {
  const { lines, settle } = setUp(context, files, "vscode-vfs");
  const doc = documentAt(
    "vscode-vfs:/config/scripts.yaml",
    files["scripts.yaml"],
  );
  await settle();
  doc.edit("room", "area");
  await settle();
  assert.match((await lines(doc))[1], /1 no longer fits/);
});

test("a macro has its line, and the way to try it", async (context) => {
  const text = "{# hi #}\n{% macro hi(name) %}{{ name }}{% endmacro %}\n";
  const { lines, settle, messages } = setUp(context, {
    ...files,
    "configuration.yaml": "template: !include templates.yaml\n",
    "templates.yaml":
      "- sensor:\n    - name: A\n      state: \"{% from 'tools.jinja' import hi %}{{ hi('x') }}\"\n",
    "custom_templates/tools.jinja": text,
  });
  const doc = documentAt("file:/config/custom_templates/tools.jinja", text);
  await settle();
  const before = await lines(doc);
  assert.match(before[0], /^1 Used by 1 .* · only the files were counted$/);
  assert.equal(before[1], "1 Try This Macro…");
  doc.edit("(name)", "(name, last)");
  await settle();
  assert.match((await lines(doc))[0], /1 no longer fits/);
  assert.match(messages(doc)[0], /^1 “last” has no default in this macro\./);
  // Half a tag says nothing about the macro yet.
  doc.edit("{{ name }}", "{{ name ");
  await settle();
  assert.match((await lines(doc))[0], /1 no longer fits/);
});

test("a file without any of it stays empty", async (context) => {
  const { lines, settle } = setUp(context, files);
  const doc = documentAt(
    "file:/config/automations.yaml",
    files["automations.yaml"],
  );
  await settle();
  assert.deepEqual(await lines(doc), []);
});
