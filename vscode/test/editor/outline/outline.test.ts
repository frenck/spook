import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import type { ExtensionContext, TreeItem } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { documentSections } from "../../../src/editor/configuration/sections.ts";
import type { Entity } from "../../../src/editor/home/entities.ts";
import type { Node } from "../../../src/editor/outline/nodes.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {}, workspace = {}, commands = {}, languages = {};
  export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
  export class ThemeIcon { constructor(id) { this.id = id } }
  export class Range { constructor(start, end) { this.start = start; this.end = end } }
  export class TreeItem {
    constructor(label, collapsibleState) {
      this.label = label;
      this.collapsibleState = collapsibleState;
    }
  }
  export class EventEmitter {
    listeners = [];
    event = (listener) => { this.listeners.push(listener); return { dispose() {} } };
    fire(value) { for (const listener of this.listeners) listener(value) }
    dispose() {}
  }
`);
const { window, workspace, commands, languages } = await import(api);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, ctx);
  },
});
const { registerOutline } =
  await import("../../../src/editor/outline/outline.ts");
hooks.deregister();

type Doc = ReturnType<typeof document>;
type Provider = {
  getChildren(node?: Node): Node[];
  getTreeItem(node: Node): TreeItem & {
    description?: string;
    command?: { command: string; arguments: unknown[] };
  };
};

const automation = `alias: Arrival
triggers:
  - trigger: state
    entity_id: binary_sensor.door
actions:
  - action: script.turn_on
    target:
      entity_id: script.welcome
  - action: light.turn_on
    target:
      entity_id: light.hall
`;

function document(path: string, text = automation) {
  const doc = {
    uri: { scheme: "file", path, toString: () => "file://" + path },
    version: 1,
    isClosed: false,
    yaml: true,
    text,
    getText: () => doc.text,
    offsetAt: (position: { offset: number }) => position.offset,
    positionAt: (offset: number) => ({
      offset,
      line: doc.text.slice(0, offset).split("\n").length - 1,
    }),
  };
  return doc;
}

function homeData(entities: () => Promise<Entity[]>) {
  return { entities } as unknown as CompletionSource["data"];
}

function entity(id: string, state: string, name?: string): Entity {
  return { id, state, name };
}

function host(
  t: TestContext,
  documents?: Parameters<typeof registerOutline>[3],
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const listeners = new Map<string, (event: never) => void>();
  const registered = new Map<string, (...args: unknown[]) => unknown>();
  const contexts: unknown[] = [];
  const shown: { doc: Doc; options: Record<string, unknown> }[] = [];
  const messages: string[] = [];
  const visibility: ((event: { visible: boolean }) => void)[] = [];
  let provider!: Provider;
  const tree = {
    visible: true,
    message: undefined as string | undefined,
    description: undefined as string | undefined,
    onDidChangeVisibility: (run: (event: { visible: boolean }) => void) =>
      visibility.push(run),
    dispose() {},
  };
  const changes: unknown[] = [];

  const listen =
    (name: string) =>
    (run: (event: never) => void): { dispose(): void } => {
      listeners.set(name, run);
      return { dispose() {} };
    };
  Object.assign(window, {
    activeTextEditor: undefined,
    visibleTextEditors: [],
    state: { focused: true },
    createTreeView(
      _: string,
      options: {
        treeDataProvider: Provider & {
          onDidChangeTreeData: (run: (value: unknown) => void) => void;
        };
      },
    ) {
      provider = options.treeDataProvider;
      options.treeDataProvider.onDidChangeTreeData((value) =>
        changes.push(value),
      );
      return tree;
    },
    onDidChangeActiveTextEditor: listen("editor"),
    onDidChangeWindowState: listen("focus"),
    onDidChangeTextEditorSelection: listen("selection"),
    async showTextDocument(doc: Doc, options: Record<string, unknown>) {
      shown.push({ doc, options });
    },
    showInformationMessage: (message: string) => messages.push(message),
    showErrorMessage: (message: string) => messages.push(message),
  });
  Object.assign(workspace, {
    onDidChangeTextDocument: listen("edit"),
    onDidCloseTextDocument: listen("close"),
  });
  const diagnostics = new Map<string, unknown[]>();
  Object.assign(languages, {
    getDiagnostics: (uri: Doc["uri"]) => diagnostics.get(uri.toString()) ?? [],
    onDidChangeDiagnostics: listen("diagnostics"),
    match: (_: unknown, doc: Doc) => (doc.yaml ? 1 : 0),
  });
  Object.assign(commands, {
    registerCommand(name: string, run: (...args: unknown[]) => unknown) {
      registered.set(name, run);
      return { dispose() {} };
    },
    executeCommand(name: string, ...args: unknown[]) {
      if (name === "setContext") contexts.push(args);
    },
  });

  let home: Entity[] = [entity("light.hall", "on", "Hall")];
  let reads = 0;
  const requested: Doc[] = [];
  const gates = new Map<Doc, { open: () => void; closed: Promise<void> }>();
  const sources = new Map<
    Doc,
    (doc: Doc, offset: number) => CompletionSource | undefined
  >();
  const remote = { home: "https://home.test/" } as Remote;
  let connected: Remote | undefined = remote;
  const subscriptions: unknown[] = [];

  function managed(doc: Doc, kind: "automation" | "dashboard" = "automation") {
    sources.set(doc, () => {
      const version = doc.version;
      return {
        text: doc.getText(),
        start: 0,
        kind,
        data: homeData(async () => {
          reads++;
          return home;
        }),
        current: () => !doc.isClosed && doc.version === version,
      };
    });
  }

  const refresh = registerOutline(
    { subscriptions } as unknown as ExtensionContext,
    async (doc, offset) => {
      const known = doc as unknown as Doc;
      requested.push(known);
      await gates.get(known)?.closed;
      return sources.get(known)?.(known, offset);
    },
    () => connected,
    documents,
  );

  function activate(doc: Doc, offset = 0) {
    (window as { activeTextEditor: unknown }).activeTextEditor = {
      document: doc,
      selection: { active: { offset } },
      viewColumn: 1,
    };
    listeners.get("editor")!(undefined as never);
  }

  return {
    tree,
    remote,
    dispose: () => {
      for (const entry of subscriptions)
        (entry as { dispose?: () => void })?.dispose?.();
    },
    changes,
    shown,
    messages,
    contexts,
    requested,
    sources,
    managed,
    activate,
    move(offset: number) {
      const textEditor = window.activeTextEditor;
      textEditor.selection = { active: { offset } };
      listeners.get("selection")!({
        textEditor,
        selections: [textEditor.selection],
      } as never);
    },
    diagnose(doc: Doc, issues: unknown[]) {
      diagnostics.set(doc.uri.toString(), issues);
      listeners.get("diagnostics")!({ uris: [doc.uri] } as never);
    },
    refresh,
    visibility,
    registered,
    emit: (name: string, event: unknown) =>
      listeners.get(name)!(event as never),
    setHome(next: Entity[]) {
      home = next;
    },
    disconnect() {
      connected = undefined;
    },
    reads: () => reads,
    // The next answer for this document waits until it is released.
    hold(doc: Doc) {
      let open!: () => void;
      const closed = new Promise<void>((resolve) => (open = resolve));
      gates.set(doc, { open, closed });
    },
    release(doc: Doc) {
      gates.get(doc)?.open();
    },
    roots: () => provider.getChildren(),
    children: (node: Node) => provider.getChildren(node),
    item: (node: Node) => provider.getTreeItem(node),
    find(label: string) {
      const search = (nodes: Node[]): Node | undefined => {
        for (const node of nodes) {
          if (node.label === label) return node;
          const inner = search(node.children);
          if (inner) return inner;
        }
      };
      return search(provider.getChildren());
    },
    click(node: Node) {
      const { command, arguments: args } = provider.getTreeItem(node).command!;
      return registered.get(command)!(...args);
    },
    async settle(ms = 300) {
      t.mock.timers.tick(ms);
      await flush();
      await flush();
    },
    async ready() {
      await flush();
      await flush();
    },
  };
}

test("follows the active document and shows states beside its entities", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();

  assert.deepEqual(
    h.roots().map(({ label }) => label),
    ["Triggers", "Actions", "Entities", "Dependencies"],
  );
  assert.equal(h.tree.description, "arrival.yaml");
  assert.equal(h.tree.message, undefined);

  const hall = h.find("light.hall")!;
  assert.equal(h.item(hall).description, "on · Hall");
  const door = h.find("binary_sensor.door")!;
  assert.equal(h.item(door).description, "No state");
  assert.equal(
    h.item(door).accessibilityInformation?.label,
    "binary_sensor.door, No state",
  );
  assert.equal(h.item(h.find("script.welcome")!).description, "No state");
});

test("groups start open and plain rows have nothing to open", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();

  const [triggers] = h.roots();
  assert.equal(h.item(triggers).collapsibleState, 2);
  assert.equal(h.item(h.children(triggers)[0]).collapsibleState, 0);
});

test("a hidden view reads nothing until it is shown", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.tree.visible = false;
  h.activate(doc);
  await h.ready();

  assert.equal(h.requested.length, 0);
  assert.deepEqual(h.roots(), []);

  h.tree.visible = true;
  h.visibility[0]({ visible: true });
  await h.ready();

  assert.equal(h.requested.length, 1);
  assert.ok(h.roots().length);
});

test("clicking a row selects its exact source", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();

  await h.click(h.find("light.hall")!);

  const [{ doc: opened, options }] = h.shown;
  assert.equal(opened, doc);
  const { start, end } = options.selection as {
    start: { offset: number };
    end: { offset: number };
  };
  assert.equal(doc.text.slice(start.offset, end.offset), "light.hall");
  assert.equal(options.viewColumn, undefined);
  assert.equal(options.preview, false);
});

test("each use of a repeated entity opens its own place", async (t) => {
  const h = host(t);
  const text =
    automation +
    "  - action: light.toggle\n    target:\n      entity_id: light.hall\n";
  const doc = document("/config/arrival.yaml", text);
  h.managed(doc);
  h.activate(doc);
  await h.ready();

  const hall = h.find("light.hall")!;
  assert.equal(h.item(hall).collapsibleState, 1);
  assert.match(h.item(hall).description!, /2 uses/);
  assert.equal(
    h.item(hall).accessibilityInformation?.label,
    "light.hall, Hall, State on, 2 uses",
  );
  const uses = h.children(hall);
  assert.deepEqual(
    uses.map(({ label }) => label),
    ["Line 11", "Line 14"],
  );

  await h.click(uses[1]);
  const [{ options }] = h.shown;
  const { start, end } = options.selection as {
    start: { offset: number };
    end: { offset: number };
  };
  assert.equal(start.offset, text.lastIndexOf("light.hall"));
  assert.equal(text.slice(start.offset, end.offset), "light.hall");
});

test("a blueprint instance shows its inputs and opens each key", async (t) => {
  const h = host(t);
  const text = `alias: Arrival
use_blueprint:
  path: frenck/arrival.yaml
  input:
    door: binary_sensor.door
    delay: 5
`;
  const doc = document("/config/arrival.yaml", text);
  h.managed(doc);
  h.activate(doc);
  await h.ready();

  const [inputs] = h.roots();
  assert.equal(inputs.label, "Inputs");
  assert.equal(h.item(inputs).collapsibleState, 2);
  assert.deepEqual(
    h.children(inputs).map((node) => [node.label, h.item(node).description]),
    [
      ["door", "binary_sensor.door"],
      ["delay", "5"],
    ],
  );

  await h.click(h.find("delay")!);
  const { start, end } = h.shown[0].options.selection as {
    start: { offset: number };
    end: { offset: number };
  };
  assert.equal(text.slice(start.offset, end.offset), "delay");
});

test("a click on a use after an edit rereads instead of guessing", async (t) => {
  const h = host(t);
  const text =
    automation +
    "  - action: light.toggle\n    target:\n      entity_id: light.hall\n";
  const doc = document("/config/arrival.yaml", text);
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const [, second] = h.children(h.find("light.hall")!);

  doc.version++;
  doc.text = "# note\n" + doc.text;
  await h.click(second);
  await h.ready();

  assert.equal(h.shown.length, 0);
  assert.deepEqual(
    h.children(h.find("light.hall")!).map(({ label }) => label),
    ["Line 12", "Line 15"],
  );
});

test("a click after an edit rereads instead of guessing a position", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const before = h.requested.length;
  const row = h.find("light.hall")!;

  doc.version++;
  doc.text = "# note\n" + doc.text;
  await h.click(row);
  await h.ready();

  assert.equal(h.shown.length, 0);
  assert.equal(h.requested.length, before + 1);
  await h.click(h.find("light.hall")!);
  assert.equal(h.shown.length, 1);
});

test("a row from an earlier outline does nothing", async (t) => {
  const h = host(t);
  const first = document("/config/first.yaml");
  const second = document("/config/second.yaml");
  h.managed(first);
  h.managed(second);
  h.activate(first);
  await h.ready();
  const { arguments: args } = h.item(h.find("light.hall")!).command!;

  h.activate(second);
  await h.ready();
  await h.registered.get("spook.revealOutline")!(...args);
  await h.registered.get("spook.revealOutline")!(args[0], "nonsense");
  await h.registered.get("spook.revealOutline")!("x", 5);

  assert.equal(h.shown.length, 0);
});

test("a row drawn just before a refresh of the same text still works", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const { arguments: args } = h.item(h.find("light.hall")!).command!;
  const drawn = h.changes.length;

  await h.registered.get("spook.refreshOutline")!();
  await h.ready();
  assert.ok(h.changes.length > drawn);
  await h.registered.get("spook.revealOutline")!(...args);

  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].doc, doc);
});

test("a row works while the outline waits to be read again", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  let fresh = true;
  const read = h.sources.get(doc)!;
  h.sources.set(doc, (known, offset) => {
    const source = read(known, offset)!;
    return { ...source, current: () => fresh && source.current() };
  });
  h.activate(doc);
  await h.ready();

  // Another file of the configuration changed. This text is still the same.
  fresh = false;
  await h.click(h.find("light.hall")!);

  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].doc, doc);
});

test("a row whose ID now stands for another place does nothing", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const { arguments: args } = h.item(h.find("light.hall")!).command!;
  const [key, id, start] = args as [string, string, number];

  await h.registered.get("spook.revealOutline")!(key, id, start - 1);

  assert.equal(h.shown.length, 0);
});

test("edits settle before the document is read again", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const before = h.requested.length;

  for (let index = 0; index < 3; index++) {
    doc.version++;
    h.emit("edit", { document: doc, contentChanges: [{}] });
    await h.settle(100);
  }
  assert.equal(h.requested.length, before);

  await h.settle(300);
  assert.equal(h.requested.length, before + 1);
});

test("edits of other documents and saves without changes are ignored", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  const other = document("/config/other.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const before = h.requested.length;

  h.emit("edit", { document: other, contentChanges: [{}] });
  h.emit("edit", { document: doc, contentChanges: [] });
  await h.settle(1000);

  assert.equal(h.requested.length, before);
});

test("pinning holds one document while the editor moves on", async (t) => {
  const h = host(t);
  const first = document("/config/first.yaml");
  const second = document("/config/second.yaml", "triggers: []\nactions: []\n");
  h.managed(first);
  h.managed(second);
  h.activate(first);
  await h.ready();

  h.registered.get("spook.pinOutline")!();
  assert.deepEqual(h.contexts.at(-1), ["spook.outlinePinned", true]);
  assert.equal(h.tree.description, "first.yaml · Pinned");

  h.activate(second);
  await h.ready();
  assert.equal(h.tree.description, "first.yaml · Pinned");
  assert.ok(h.find("light.hall"));

  // The pinned document still follows its own edits.
  first.version++;
  first.text = automation.replace("light.hall", "light.porch");
  h.emit("edit", { document: first, contentChanges: [{}] });
  await h.settle();
  assert.ok(h.find("light.porch"));

  h.registered.get("spook.unpinOutline")!();
  assert.deepEqual(h.contexts.at(-1), ["spook.outlinePinned", false]);
  await h.ready();
  assert.equal(h.tree.description, "second.yaml");
  assert.equal(h.find("light.porch"), undefined);
});

test("a percent in the name of a file is just that", async (t) => {
  const h = host(t);
  const doc = document("/config/100% of 20%25.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  h.registered.get("spook.pinOutline")!();
  assert.equal(h.tree.description, "100% of 20%25.yaml · Pinned");
});

test("pinned navigation opens the pinned document, not the active one", async (t) => {
  const h = host(t);
  const first = document("/config/first.yaml");
  const second = document("/config/second.yaml");
  h.managed(first);
  h.managed(second);
  h.activate(first);
  await h.ready();
  h.registered.get("spook.pinOutline")!();
  h.activate(second);
  await h.ready();

  await h.click(h.find("light.hall")!);

  assert.equal(h.shown[0].doc, first);
});

test("closing the pinned document releases the pin", async (t) => {
  const h = host(t);
  const first = document("/config/first.yaml");
  const second = document("/config/second.yaml");
  h.managed(first);
  h.managed(second);
  h.activate(first);
  await h.ready();
  h.registered.get("spook.pinOutline")!();
  h.activate(second);
  await h.ready();

  first.isClosed = true;
  h.emit("close", first);
  await h.ready();

  assert.deepEqual(h.contexts.at(-1), ["spook.outlinePinned", false]);
  assert.equal(h.tree.description, "second.yaml");
});

test("pinning with nothing to pin explains itself", async (t) => {
  const h = host(t);

  h.registered.get("spook.pinOutline")!();

  assert.equal(h.messages.length, 1);
  assert.deepEqual(h.contexts.at(-1), ["spook.outlinePinned", false]);
});

test("editors without an outline leave the last document in place", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  const log = document("/tmp/notes.py");
  log.yaml = false;
  h.managed(doc);
  h.activate(doc);
  await h.ready();

  h.activate(log);
  await h.ready();
  assert.ok(h.find("light.hall"));

  (window as { activeTextEditor: unknown }).activeTextEditor = undefined;
  h.emit("editor", undefined);
  await h.ready();
  assert.ok(h.find("light.hall"));

  // A YAML file the extension does not own also has nothing to offer.
  const unrelated = document("/work/compose.yaml");
  h.activate(unrelated);
  await h.ready();
  assert.ok(h.find("light.hall"));
});

test("closing the followed document empties the view", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();

  doc.isClosed = true;
  (window as { activeTextEditor: unknown }).activeTextEditor = undefined;
  h.emit("close", doc);
  await h.ready();

  assert.deepEqual(h.roots(), []);
  assert.equal(
    h.tree.message,
    "Open an item from Home or a linked configuration file.",
  );
  assert.equal(h.tree.description, undefined);
});

test("a slow answer for an earlier document never replaces the current one", async (t) => {
  const h = host(t);
  const slow = document("/config/slow.yaml", "triggers: []\nactions: []\n");
  const quick = document("/config/quick.yaml");
  h.managed(slow);
  h.managed(quick);
  h.hold(slow);

  h.activate(slow);
  await h.ready();
  h.activate(quick);
  await h.ready();
  h.release(slow);
  await h.ready();

  assert.equal(h.tree.description, "quick.yaml");
  assert.ok(h.find("light.hall"));
});

test("an answer that went stale while states loaded is dropped", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.sources.set(doc, () => {
    const version = doc.version;
    return {
      text: doc.getText(),
      start: 0,
      kind: "automation",
      // The edit lands while the home answers.
      data: homeData(async () => {
        doc.version++;
        return [];
      }),
      current: () => doc.version === version,
    } as CompletionSource;
  });
  h.activate(doc);
  await h.ready();
  assert.deepEqual(h.roots(), []);

  h.managed(doc);
  h.emit("edit", { document: doc, contentChanges: [{}] });
  await h.settle();
  assert.ok(h.roots().length);
});

test("an answer that is already stale keeps the outline on screen", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();

  h.sources.set(
    doc,
    () =>
      ({
        text: doc.getText(),
        start: 0,
        kind: "automation",
        current: () => false,
      }) as CompletionSource,
  );
  h.emit("edit", { document: doc, contentChanges: [{}] });
  await h.settle();

  assert.ok(h.find("light.hall"));
  assert.equal(h.tree.message, undefined);
});

test("a resolver that fails is treated as nothing to follow", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.sources.set(doc, () => {
    throw new Error("The project could not be read.");
  });
  h.activate(doc);
  await h.ready();

  assert.deepEqual(h.roots(), []);
  assert.equal(
    h.tree.message,
    "Open an item from Home or a linked configuration file.",
  );
});

test("states refresh while the view is open and stay quiet when nothing changed", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const painted = h.changes.length;
  const reads = h.reads();

  await h.settle(10_000);
  assert.equal(h.reads(), reads + 1);
  assert.equal(h.changes.length, painted);

  h.setHome([entity("light.hall", "off", "Hall")]);
  await h.settle(10_000);
  assert.equal(h.changes.length, painted + 1);
  assert.equal(h.item(h.find("light.hall")!).description, "off · Hall");
});

test("polling pauses in the background and with a hidden view", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const reads = h.reads();

  (window as { state: { focused: boolean } }).state.focused = false;
  await h.settle(10_000);
  assert.equal(h.reads(), reads);

  (window as { state: { focused: boolean } }).state.focused = true;
  h.tree.visible = false;
  h.visibility[0]({ visible: false });
  await h.settle(30_000);
  assert.equal(h.reads(), reads);
});

test("without a connected home the outline shows no states", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.disconnect();
  h.activate(doc);
  await h.ready();

  assert.equal(h.reads(), 0);
  assert.equal(h.item(h.find("light.hall")!).description, "");
  assert.equal(h.tree.message, "Entity states are not available.");
});

test("a home change rereads states for the open document", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();

  h.setHome([entity("light.hall", "unavailable")]);
  h.refresh();
  await h.ready();

  assert.equal(h.item(h.find("light.hall")!).description, "unavailable");
});

test("a dashboard shows views and cards", async (t) => {
  const h = host(t);
  const doc = document(
    "/config/home.yaml",
    "views:\n  - title: Home\n    cards:\n      - type: entities\n        entities:\n          - light.hall\n",
  );
  h.managed(doc, "dashboard");
  h.activate(doc);
  await h.ready();

  assert.deepEqual(
    h.roots().map(({ label }) => label),
    ["Home", "Entities"],
  );
});

test("repeated dashboard parts announce their position and reveal their own label", async (t) => {
  const h = host(t);
  const text = `views:
  - title: Home
    badges: [light.hall, light.hall]
    sections:
      - title: Lights
        cards: [{type: tile, name: Lamp}, {type: tile, name: Lamp}]
      - title: Lights
        cards: [{type: tile, name: Lamp}]
  - title: Home
`;
  const doc = document("/config/home.yaml", text);
  h.managed(doc, "dashboard");
  h.activate(doc);
  await h.ready();

  const [first, second] = h.roots();
  const [badge, otherBadge, section, otherSection] = h.children(first);
  const [card, otherCard] = h.children(section);
  assert.equal(h.item(h.children(otherSection)[0]).description, "Card · tile");
  for (const [parts, name, detail] of [
    [[first, second], "Home", "View"],
    [[badge, otherBadge], "light.hall", "Badge"],
    [[section, otherSection], "Lights", "Section"],
    [[card, otherCard], "Lamp", "Card · tile"],
  ] as const) {
    let offset = -1;
    for (const [index, part] of parts.entries()) {
      const row = h.item(part);
      assert.equal(row.description, `${detail} · ${index + 1} of 2`);
      assert.equal(
        row.accessibilityInformation?.label,
        `${name}, ${row.description}`,
      );
      await h.click(part);
      offset = text.indexOf(name, offset + 1);
      const { start, end } = h.shown.at(-1)!.options.selection as {
        start: { offset: number };
        end: { offset: number };
      };
      assert.equal(start.offset, offset);
      assert.equal(end.offset, offset + name.length);
    }
  }
});

function linkedFile(h: ReturnType<typeof host>) {
  const file = "- alias: One\n  triggers: []\n- alias: Two\n  triggers: []\n";
  const doc = document("/config/automations.yaml", file);
  const second = file.indexOf("- alias: Two");
  h.sources.set(doc, (_, offset) => {
    const version = doc.version;
    const section = documentSections(doc, "automation").find(
      ({ start, end }) => start <= offset && offset <= end,
    );
    if (!section) return;
    return {
      ...section,
      documentEntities: () => [],
      current: () => doc.version === version,
    };
  });
  return { doc, second };
}

test("a linked file reads again only when the cursor leaves its section", async (t) => {
  const h = host(t);
  const { doc, second } = linkedFile(h);
  h.activate(doc, 3);
  await h.ready();
  assert.equal(h.tree.description, "One · automations.yaml");
  const before = h.requested.length;

  h.move(10);
  await h.settle();
  assert.equal(h.requested.length, before);

  h.move(second + 5);
  await h.settle();
  assert.equal(h.requested.length, before + 1);
  assert.equal(h.tree.description, "Two · automations.yaml");
});

test("returning to the displayed section discards a late answer for another section", async (t) => {
  const h = host(t);
  const { doc, second } = linkedFile(h);
  h.activate(doc, 3);
  await h.ready();
  assert.equal(h.tree.description, "One · automations.yaml");

  h.hold(doc);
  h.move(second + 5);
  await h.settle();
  assert.equal(h.requested.length, 2);
  h.move(10);
  h.release(doc);
  await h.ready();
  assert.equal(h.tree.description, "One · automations.yaml");
  await h.settle();
  assert.equal(h.tree.description, "One · automations.yaml");
});

test("pinning the visible outline discards a pending answer for another editor", async (t) => {
  const h = host(t);
  const first = document("/config/first.yaml");
  const second = document("/config/second.yaml", "actions: []\n");
  h.managed(first);
  h.managed(second);
  h.activate(first);
  await h.ready();

  h.hold(second);
  h.activate(second);
  await h.ready();
  assert.equal(h.requested.at(-1), second);
  h.registered.get("spook.pinOutline")!();
  h.release(second);
  await h.ready();
  assert.equal(h.tree.description, "first.yaml · Pinned");
  await h.click(h.find("light.hall")!);
  assert.equal(h.shown[0].doc, first);
});

test("diagnostics refresh clickable problems in the current linked section without an edit", async (t) => {
  const h = host(t);
  const { doc, second } = linkedFile(h);
  h.activate(doc, second + 3);
  await h.ready();
  assert.equal(h.find("Problems"), undefined);

  function issue(name: string) {
    const start = doc.text.indexOf(name);
    return {
      source: "Spook",
      severity: 1,
      message: "Check " + name,
      range: {
        start: doc.positionAt(start),
        end: doc.positionAt(start + name.length),
      },
    };
  }
  h.diagnose(doc, [issue("One"), issue("Two")]);
  await h.settle();
  const problems = h.find("Problems");
  assert.ok(problems);
  assert.deepEqual(
    h.children(problems).map((node) => node.label),
    ["Check Two"],
  );
  const changes = h.changes.length;
  h.diagnose(doc, [issue("Two")]);
  await h.settle();
  assert.equal(h.changes.length, changes);
  const [row] = h.children(problems);
  assert.equal(
    h.item(row).accessibilityInformation?.label,
    "Warning, Line 3, Check Two",
  );
  await h.click(row);
  assert.equal(h.shown[0].doc, doc);
  const { start, end } = h.shown[0].options.selection as {
    start: { offset: number };
    end: { offset: number };
  };
  assert.equal(start.offset, doc.text.indexOf("Two"));
  assert.equal(doc.text.slice(start.offset, end.offset), "Two");

  h.diagnose(doc, [{ ...issue("Two"), severity: 0 }]);
  await h.settle();
  assert.equal(
    h.item(h.find("Check Two")!).accessibilityInformation?.label,
    "Error, Line 3, Check Two",
  );

  h.diagnose(doc, [issue("One")]);
  await h.settle();
  assert.equal(h.find("Problems"), undefined);
  h.move(3);
  await h.settle();
  assert.ok(h.find("Check One"));
});

test("the outline of a document stays while its home is away", async (t) => {
  const h = host(t);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const labels = h.roots().map(({ label }) => label);
  // Something without an outline is active now, like the terminal.
  window.activeTextEditor = undefined;
  h.emit("editor", undefined);
  await h.ready();

  const { home } = h.remote;
  h.disconnect();
  h.refresh({ home, name: "Home", since: 0, state: "reconnecting" });
  assert.deepEqual(
    h.roots().map(({ label }) => label),
    labels,
  );
  await h.settle();
  assert.deepEqual(
    h.roots().map(({ label }) => label),
    labels,
  );

  h.refresh();
  assert.deepEqual(h.roots(), []);
});

function live(h: ReturnType<typeof host>) {
  const subscriptions: {
    ids: string[];
    send: (event: unknown) => void;
    stopped: boolean;
    ack: () => void;
    fail: () => void;
  }[] = [];
  Object.assign(h.remote, {
    client: {
      subscribe(
        type: string,
        fields: { entity_ids: string[] },
        send: (event: unknown) => void,
      ) {
        assert.equal(type, "subscribe_entities");
        assert.ok(fields.entity_ids.length);
        return new Promise<() => void>((resolve, reject) => {
          const sub = {
            ids: fields.entity_ids,
            send,
            stopped: false,
            ack: () =>
              resolve(() => {
                sub.stopped = true;
              }),
            fail: () => reject(Error("unknown_command")),
          };
          subscriptions.push(sub);
        });
      },
    },
  });
  return subscriptions;
}

test("subscribe only to outline entities and retain the feed through edits until the IDs change", async (t) => {
  const h = host(t);
  const subscriptions = live(h);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const [first] = subscriptions;
  assert.deepEqual([...first.ids].sort(), [
    "binary_sensor.door",
    "light.hall",
    "script.welcome",
  ]);
  first.send({
    a: { "light.hall": { s: "on", a: { friendly_name: "Hall" } } },
  });
  first.ack();
  assert.equal(h.item(h.find("light.hall")!).description, "on · Hall");
  const count = h.changes.length;
  first.send({ c: { "light.hall": { "+": { a: { brightness: 40 } } } } });
  await h.settle(100);
  assert.equal(h.changes.length, count);
  doc.text = "# changed\n" + doc.text;
  doc.version++;
  h.emit("edit", { document: doc, contentChanges: [{}] });
  first.send({ c: { "light.hall": { "+": { s: "off" } } } });
  await h.settle(300);
  assert.equal(subscriptions.length, 1);
  assert.equal(h.item(h.find("light.hall")!).description, "off · Hall");
  await h.settle(30_000);
  assert.equal(h.reads(), 0);
  doc.text = doc.text.replace("light.hall", "light.study");
  doc.version++;
  h.emit("edit", { document: doc, contentChanges: [{}] });
  await h.settle();
  assert.equal(first.stopped, true);
  assert.ok(subscriptions[1].ids.includes("light.study"));
  subscriptions[1].send({ a: { "light.study": { s: "on" } } });
  first.send({ r: ["light.hall"] });
  await h.settle(100);
  assert.equal(h.item(h.find("light.study")!).description, "on");
  h.dispose();
  subscriptions[1].ack();
  await h.ready();
  assert.equal(subscriptions[1].stopped, true);
});

test("screen reader labels follow live readings without repeating entity IDs", async (t) => {
  const h = host(t);
  const subscriptions = live(h);
  const doc = document(
    "/config/arrival.yaml",
    automation.replace("light.hall", "sensor.hall"),
  );
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const hall = h.find("sensor.hall")!;
  const label = () => h.item(hall).accessibilityInformation?.label;
  assert.equal(label(), undefined);
  const [feed] = subscriptions;
  feed.ack();
  feed.send({
    a: {
      "sensor.hall": {
        s: "21",
        a: { friendly_name: "sensor.hall", unit_of_measurement: "°C" },
      },
    },
  });
  assert.equal(label(), "sensor.hall, State 21 °C");
  feed.send({ c: { "sensor.hall": { "+": { s: "unavailable" } } } });
  await h.settle(100);
  assert.equal(label(), "sensor.hall, State unavailable");
  h.dispose();
});

test("release the feed on blur, hide and disconnect, including late acknowledgements", async (t) => {
  const h = host(t);
  const subs = live(h);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  subs[0].send({ a: { "light.hall": { s: "on" } } });
  subs[0].send({ r: ["light.hall"] });
  window.state.focused = false;
  h.emit("focus", window.state);
  subs[0].ack();
  await h.ready();
  assert.equal(subs[0].stopped, true);
  window.state.focused = true;
  h.emit("focus", window.state);
  await h.ready();
  subs[1].ack();
  await h.ready();
  subs[1].send({ a: { "light.hall": { s: "on" } } });
  subs[1].send({ c: { "light.hall": { "+": { s: "off" } } } });
  await h.settle(100);
  assert.equal(h.item(h.find("light.hall")!).description, "off");
  h.tree.visible = false;
  h.visibility[0]({ visible: false });
  assert.equal(subs[1].stopped, true);
  h.tree.visible = true;
  h.visibility[0]({ visible: true });
  await h.ready();
  subs[2].ack();
  await h.ready();
  h.disconnect();
  h.refresh();
  await h.ready();
  assert.equal(subs[2].stopped, true);
  subs[2].send({ a: { "light.hall": { s: "on" } } });
  assert.equal(h.item(h.find("light.hall")!).description, "");
  assert.equal(h.reads(), 0);
});

test("linked YAML only sends IDs advertised by this home and never an empty filter", async (t) => {
  const h = host(t);
  const subs = live(h);
  const doc = document("/config/local.yaml");
  h.sources.set(doc, () => ({
    text: doc.text,
    start: 0,
    current: () => true,
    documentEntities: () => [
      { id: "sensor.unpublished", start: 0 },
      { id: "light.hall", start: 20 },
    ],
    data: homeData(async () => [entity("light.hall", "on")]),
  }));
  h.activate(doc);
  await h.ready();
  assert.deepEqual(subs[0].ids, ["light.hall"]);
  subs[0].ack();
  const unknown = document("/config/other.yaml");
  h.sources.set(unknown, () => ({
    text: unknown.text,
    start: 0,
    current: () => true,
    documentEntities: () => [{ id: "sensor.unpublished", start: 0 }],
    data: homeData(async () => []),
  }));
  h.activate(unknown);
  await h.ready();
  assert.equal(subs.length, 1);
  assert.equal(subs[0].stopped, true);
  assert.equal(h.item(h.find("sensor.unpublished")!).description, "No state");
});

test("a rejected filtered subscription falls back to cached reads only while visible", async (t) => {
  const h = host(t);
  const subs = live(h);
  const doc = document("/config/arrival.yaml");
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  subs[0].fail();
  await h.ready();
  assert.equal(h.item(h.find("light.hall")!).description, "on · Hall");
  assert.equal(h.reads(), 1);
  await h.settle(10_000);
  assert.equal(h.reads(), 2);
  h.tree.visible = false;
  h.visibility[0]({ visible: false });
  await h.settle(10_000);
  assert.equal(h.reads(), 2);
});

test("configuration edits leave a pinned managed outline and its live feed alone", async (t) => {
  const h = host(t);
  const subscriptions = live(h);
  const doc = document("/arrival.yaml");
  doc.uri.scheme = "spook";
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  h.registered.get("spook.pinOutline")!();
  await h.ready();

  const other = document("/config/other.yaml");
  h.activate(other);
  const reads = h.requested.length;
  const changes = h.changes.length;
  for (let i = 0; i < 3; i++) {
    other.version++;
    h.emit("edit", { document: other, contentChanges: [{}] });
    h.refresh();
    await h.ready();
  }
  await h.settle();
  assert.equal(h.requested.length, reads);
  assert.equal(h.changes.length, changes);
  assert.equal(subscriptions.length, 1);

  await h.registered.get("spook.refreshOutline")!();
  assert.equal(h.requested.length, reads + 1);
  h.dispose();
});

test("open the exact recent run, follow a resolved target and discard stale rows on disconnect", async (t) => {
  const opened: string[] = [];
  const draft = {
    home: "https://home.test/",
    ref: { id: "automation.hall", kind: "automation" },
    kind: "automation",
    key: "77",
    isNew: false,
  } as import("../../../src/editor/drafts/draft.ts").Draft;
  const h = host(t, {
    lookup: () => draft,
    async open(_, match) {
      opened.push(match.run.id);
    },
  });
  let stopped = 0;
  Object.assign(h.remote, {
    client: {
      result: { capabilities: [] },
      async request(type: string) {
        if (type === "trace/list")
          return [
            {
              domain: "automation",
              item_id: "77",
              run_id: "123",
              timestamp: { start: "2026-01-02T03:00:00Z" },
              script_execution: "finished",
            },
          ];
        if (type === "explain_target")
          return {
            includes: [{ type: "area", id: "hall", entities: ["light.desk"] }],
            excludes: [],
          };
        throw Error("Unexpected request");
      },
      async subscribe() {
        return () => {
          stopped++;
        };
      },
    },
  });
  const doc = document(
    "/config/arrival.yaml",
    "actions:\n  - action: light.turn_on\n    target: {area_id: hall}",
  );
  h.managed(doc);
  h.activate(doc);
  await h.ready();
  const run = h.find("Finished")!;
  assert.ok(run);
  assert.equal(h.item(h.find("Recent runs")!).collapsibleState, 1);
  await h.click(run);
  assert.deepEqual(opened, ["123"]);
  await h.click(h.find("light.desk")!);
  assert.equal(h.shown[0].doc, doc);
  const old = h.item(run).command!;
  h.disconnect();
  h.refresh();
  await h.ready();
  assert.ok(stopped > 0);
  assert.equal(h.find("Recent runs"), undefined);
  await h.registered.get(old.command)!(...old.arguments!);
  assert.deepEqual(opened, ["123"]);
});

test("linked blueprint definitions open input declarations and each tagged use", async (t) => {
  const h = host(t);
  const header = "# Configuration\n";
  const text = `blueprint:
  name: Arrival
  domain: automation
  input:
    devices:
      input:
        "door":
          selector: {entity: {}}
    delay:
      default: private
triggers:
  - trigger: state
    entity_id: !input door
conditions:
  - condition: state
    entity_id: !input 'door'
    state: 'on'
actions: []
`;
  const doc = document(
    "/config/blueprints/automation/example/arrival.yaml",
    header + text,
  );
  h.sources.set(doc, () => ({
    kind: "automation",
    start: header.length,
    text,
    current: () => true,
    documentEntities: () => [],
  }));
  h.activate(doc, header.length);
  await h.ready();
  const [inputs] = h.roots();
  assert.equal(inputs.label, "Inputs");
  assert.deepEqual(
    h.children(inputs).map((node) => [node.label, node.description]),
    [
      ["door", "Required"],
      ["delay", undefined],
    ],
  );
  const [door] = h.children(inputs);
  const uses = h.children(door);
  assert.deepEqual(
    uses.map((node) => node.label),
    ["Line 14", "Line 17"],
  );
  for (const row of [door, ...uses]) await h.click(row);
  assert.deepEqual(
    h.shown.map(({ options }) => {
      const { start, end } = options.selection as {
        start: { offset: number };
        end: { offset: number };
      };
      assert.equal(doc.text.slice(start.offset, end.offset), "door");
      return start.offset;
    }),
    [...doc.text.matchAll(/door/g)].map((match) => match.index),
  );
});

test("a linked blueprint entity input shows its live state and opens its value", async (t) => {
  const h = host(t);
  const subs = live(h);
  const text = `- alias: First
  triggers: []
- alias: Arrival
  use_blueprint:
    path: example/arrival.yaml
    input:
      door: 'binary_sensor.door'
      description: light.text
`;
  const start = text.indexOf("- alias: Arrival");
  const doc = document("/config/automations.yaml", text);
  const door = "binary_sensor.door";
  h.sources.set(doc, () => ({
    text: text.slice(start).replace("- ", "  "),
    start,
    kind: "automation",
    current: () => true,
    documentEntities: () => [
      { id: "light.text", start: text.indexOf("light.text") },
    ],
    blueprintEntities: () => [{ id: door, start: text.indexOf(door) }],
    data: homeData(async () => [
      entity(door, "off"),
      entity("light.text", "on"),
    ]),
  }));
  h.activate(doc, start + 5);
  await h.ready();
  assert.deepEqual(subs[0].ids, [door]);
  subs[0].send({ a: { [door]: { s: "on" } } });
  subs[0].ack();
  await h.settle(100);
  const row = h.find(door)!;
  assert.equal(h.item(row).description, "on");
  await h.click(row);
  const selection = h.shown[0].options.selection as {
    start: { offset: number };
    end: { offset: number };
  };
  assert.equal(text.slice(selection.start.offset, selection.end.offset), door);
});

function managedBlueprint(
  h: ReturnType<typeof host>,
  lookup: () => Promise<unknown[]>,
) {
  const doc = document(
    "/scripts/arrival.yaml",
    `alias: Arrival
use_blueprint:
  path: example/arrival.yaml
  input:
    lamp: 'light.hall'
    destination: {entity_id: script.welcome}
    entity_id: light.caption
`,
  );
  doc.uri.scheme = "spook";
  h.sources.set(doc, () => {
    const version = doc.version;
    return {
      start: 0,
      text: doc.text,
      kind: "script",
      current: () => !doc.isClosed && version === doc.version,
      data: {
        blueprints: async (kind: string) => {
          assert.equal(kind, "script");
          return lookup();
        },
        entities: async () => [],
      } as unknown as CompletionSource["data"],
    };
  });
  return doc;
}

const arrival = {
  path: "example/arrival.yaml",
  inputs: [
    { id: "lamp", selector: { entity: {} } },
    { id: "destination", selector: { target: {} } },
    { id: "entity_id", selector: { text: {} } },
  ],
};

test("managed blueprint entity and target inputs show live states and open their values", async (t) => {
  const h = host(t);
  const subs = live(h);
  const doc = managedBlueprint(h, async () => [
    arrival,
    { ...arrival, path: "other/arrival.yaml" },
  ]);
  h.activate(doc);
  await h.ready();
  assert.ok(h.find("Inputs"));
  assert.deepEqual([...subs[0].ids].sort(), ["light.hall", "script.welcome"]);
  subs[0].send({ a: { "light.hall": { s: "on" } } });
  subs[0].ack();
  const lamp = h.find("light.hall")!;
  assert.equal(h.item(lamp).description, "on");
  assert.ok(h.find("script.welcome"));
  assert.equal(h.find("light.caption"), undefined);
  await h.click(lamp);
  const selection = h.shown[0].options.selection as {
    start: { offset: number };
    end: { offset: number };
  };
  assert.equal(
    doc.text.slice(selection.start.offset, selection.end.offset),
    "light.hall",
  );
});

test("missing, ambiguous or unavailable catalogs leave managed blueprint input keys usable", async (t) => {
  const h = host(t);
  const subs = live(h);
  let lookup: () => Promise<unknown[]> = async () => [];
  const doc = managedBlueprint(h, () => lookup());
  for (lookup of [
    async () => [],
    async () => [arrival, arrival],
    async () => {
      throw Error("offline");
    },
  ]) {
    h.activate(doc);
    await h.registered.get("spook.refreshOutline")!();
    assert.ok(h.find("Inputs"));
    await h.click(h.find("lamp")!);
    assert.equal(h.shown.at(-1)?.doc, doc);
    assert.equal(subs.length, 0);
  }
});

test("late managed blueprint catalogs cannot start subscriptions after edits or disconnection", async (t) => {
  const h = host(t);
  const subs = live(h);
  for (const change of ["edit", "disconnect"]) {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let requested = false;
    const doc = managedBlueprint(h, async () => {
      requested = true;
      await pending;
      return [arrival];
    });
    h.activate(doc);
    await h.ready();
    assert.equal(requested, true);
    if (change === "edit") doc.version++;
    else h.disconnect();
    finish();
    await h.ready();
    assert.equal(subs.length, 0);
    assert.deepEqual(h.roots(), []);
  }
});

async function pinnedFile(t: TestContext) {
  const h = host(t);
  const { doc, second } = linkedFile(h);
  h.activate(doc, second + 4);
  await h.ready();
  h.registered.get("spook.pinOutline")!();
  await h.ready();
  const other = document("/config/other.yaml");
  h.managed(other);
  h.activate(other);
  const edit = (
    ...contentChanges: {
      rangeOffset: number;
      rangeLength: number;
      text: string;
    }[]
  ) => {
    for (const { rangeOffset, rangeLength, text } of [...contentChanges].sort(
      (a, b) => b.rangeOffset - a.rangeOffset,
    ))
      doc.text =
        doc.text.slice(0, rangeOffset) +
        text +
        doc.text.slice(rangeOffset + rangeLength);
    doc.version++;
    h.emit("edit", { document: doc, contentChanges });
  };
  return { h, doc, second, edit };
}

test("a pinned linked section tracks batched edits and removed siblings above it", async (t) => {
  const { h, doc, second, edit } = await pinnedFile(t);
  edit(
    { rangeOffset: 0, rangeLength: 0, text: "# 👻\n" },
    {
      rangeOffset: second,
      rangeLength: 0,
      text: "- alias: Inserted\n  triggers: []\n",
    },
  );
  await h.settle();
  assert.equal(h.tree.description, "Two · automations.yaml · Pinned");
  edit({
    rangeOffset: 0,
    rangeLength: doc.text.indexOf("- alias: Two"),
    text: "",
  });
  edit({
    rangeOffset: doc.text.indexOf("Two"),
    rangeLength: 3,
    text: "Updated",
  });
  await h.settle();
  assert.equal(h.tree.description, "Updated · automations.yaml · Pinned");
});

test("replacing the pinned section releases it instead of adopting its replacement", async (t) => {
  const { h, doc, second, edit } = await pinnedFile(t);
  edit({
    rangeOffset: second,
    rangeLength: doc.text.length - second,
    text: "- alias: Replaced\n  triggers: []\n",
  });
  await h.settle();
  assert.deepEqual(h.contexts.at(-1), ["spook.outlinePinned", false]);
  assert.equal(h.tree.description, "other.yaml");
});

test("splitting a pinned section releases an ambiguous pin", async (t) => {
  const { h, doc, edit } = await pinnedFile(t);
  edit({
    rangeOffset: doc.text.lastIndexOf("  triggers:"),
    rangeLength: 0,
    text: "- alias: Split\n",
  });
  await h.settle();
  assert.deepEqual(h.contexts.at(-1), ["spook.outlinePinned", false]);
  assert.equal(h.tree.description, "other.yaml");
});

test("deleting the pinned section never pins the sibling that takes its place", async (t) => {
  const { h, doc, second, edit } = await pinnedFile(t);
  const end = doc.text.length;
  edit({
    rangeOffset: end,
    rangeLength: 0,
    text: "- alias: Three\n  triggers: []\n",
  });
  await h.settle();
  assert.equal(h.tree.description, "Two · automations.yaml · Pinned");
  edit({ rangeOffset: second, rangeLength: end - second, text: "" });
  await h.settle();
  assert.deepEqual(h.contexts.at(-1), ["spook.outlinePinned", false]);
  assert.equal(h.tree.description, "other.yaml");
});
