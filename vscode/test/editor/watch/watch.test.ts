import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { ExtensionContext, TreeItem } from "vscode";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window={}, commands={}, workspace={}, languages={}, env={}, ColorThemeKind={}, TreeItemCollapsibleState={};
  export class Uri {}
  export class ThemeIcon {}
  export class DocumentDropEdit {}
  export class DataTransferItem {}
  export class TreeItem { constructor(label){ this.label=label } }
  export class MarkdownString {
    appendText(){ return this }
    appendMarkdown(){ return this }
  }
  export class EventEmitter {
    event = listener => { this.listener=listener };
    fire(value){this.listener?.(value)}
    dispose(){}
  }
`);
const { window, commands, workspace, Uri } = await import(api);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, ctx);
  },
});
const { registerWatch } = await import("../../../src/editor/watch/watch.ts");
const { clearHomePins } =
  await import("../../../src/editor/workspace/clear-pins.ts");
const { entityTree } =
  await import("../../../src/editor/explore/tree/entity-tree.ts");
hooks.deregister();

function selection(start: number, end = start) {
  return {
    start,
    end,
    isEmpty: start === end,
    isEqual(other: { start: number; end: number }) {
      return other.start === start && other.end === end;
    },
  };
}

// What VS Code keeps, shared by the windows on this computer.
function keychain(kept = new Map<string, string>()) {
  const heard = new Set<(event: { key: string }) => void>();
  const tell = (key: string) => {
    for (const listener of heard) listener({ key });
  };
  return {
    kept,
    window: () => ({
      async get(key: string) {
        return kept.get(key);
      },
      async store(key: string, value: string) {
        kept.set(key, value);
        tell(key);
      },
      async delete(key: string) {
        kept.delete(key);
        tell(key);
      },
      onDidChange(listener: (event: { key: string }) => void) {
        heard.add(listener);
        return { dispose: () => void heard.delete(listener) };
      },
    }),
  };
}

// Reading and writing takes a few turns, and hashes the home first.
async function settled() {
  for (let i = 0; i < 20; i++) {
    await crypto.subtle.digest("SHA-256", new Uint8Array());
    await setImmediate();
  }
}

function host(
  text = "{{ states('light.hall') }}",
  start = 0,
  { chain = keychain(), account = "a1", answers = true, connected = true } = {},
) {
  const storage = new Map<string, unknown>();
  const secrets = chain.kept;
  const safe = chain.window();
  const context = {
    subscriptions: [],
    secrets: safe,
    globalState: {
      get: (key: string) => storage.get(key),
      async update(key: string, value: unknown) {
        storage.set(key, value);
      },
    },
  } as unknown as ExtensionContext;
  let provider!: {
    getChildren(): unknown[];
    onDidChangeTreeData(changed: (value: unknown) => void): void;
    getTreeItem(row: unknown): Promise<TreeItem>;
  };
  let visibility!: () => void;
  const view = {
    visible: false,
    message: undefined as string | undefined,
    onDidExpandElement() {},
    onDidCollapseElement() {},
    onDidChangeVisibility(run: () => void) {
      visibility = run;
    },
  };
  window.createTreeView = (
    name: string,
    options: { treeDataProvider: typeof provider },
  ) => {
    if (name === "spook.entities") return { ...view };
    provider = options.treeDataProvider;
    return view;
  };
  const handlers: Record<string, (row?: unknown) => Promise<void>> = {};
  commands.registerCommand = (name: string, run: (typeof handlers)[string]) => {
    handlers[name] = run;
  };
  commands.executeCommand = () => {};
  const tree = entityTree(context);
  const feeds: {
    send: (event: unknown) => void;
    stopped: boolean;
    type: string;
    fields: unknown;
  }[] = [];
  let active: Remote | undefined;
  const source = { text, start, current: () => true, data: {} as HomeData };
  workspace.isTrusted = true;
  workspace.onDidChangeWorkspaceFolders = () => ({ dispose() {} });
  let trusted!: () => void;
  workspace.onDidGrantWorkspaceTrust = (run: () => void) => {
    trusted = run;
    return { dispose() {} };
  };
  window.activeTextEditor = {
    document: {
      uri: { path: "/test.yaml", toString: () => "file:///test.yaml" },
      version: 1,
      offsetAt: (n: number) => n,
    },
    selection: selection(start, start + text.length),
  };
  window.showInformationMessage = () => "Watch";
  window.showInputBox = () => undefined;
  const links = { active: false };
  const watch = registerWatch(
    context,
    () => active,
    tree,
    async () => source,
    () => links.active,
  );
  function connect(home: string, data?: HomeData, as = account) {
    active = {
      home,
      address: home,
      name: home,
      account: as,
      client: {
        result: { capabilities: ["script.open"] },
        async subscribe(
          type: string,
          fields: unknown,
          send: (event: unknown) => void,
        ) {
          const feed = { type, fields, send, stopped: false };
          feeds.push(feed);
          if (type === "render_template" && !answers)
            await new Promise(() => {});
          return () => {
            feed.stopped = true;
          };
        },
      },
    } as unknown as Remote;
    tree.connect(active, data);
    watch.update(active);
  }
  if (connected) connect("house");
  const rows = () => provider.getChildren();
  const drawn = () =>
    Promise.all(rows().map((row) => provider.getTreeItem(row)));
  return {
    safe,
    context,
    view,
    rows,
    drawn,
    async described() {
      return (await drawn()).map((item) => item.description);
    },
    // Adds the template of the editor, as somebody would.
    async add(template?: string) {
      if (template) {
        source.text = template;
        window.activeTextEditor.selection = selection(
          start,
          start + template.length,
        );
      }
      await handlers["spook.watchTemplate"]();
      return rows().at(-1);
    },
    rendered: () =>
      feeds
        .filter((feed) => feed.type === "render_template")
        .map((feed) => (feed.fields as { template: string }).template),
    trust() {
      workspace.isTrusted = true;
      trusted();
    },
    tree,
    links,
    watch,
    source,
    connect,
    drop() {
      const { home, name } = active!;
      const away = { home, name, since: 0, state: "reconnecting" } as const;
      active = undefined;
      tree.connect(undefined, undefined, away);
      watch.update(undefined, away);
    },
    disconnect() {
      active = undefined;
      tree.connect();
      watch.update();
    },
    async reconnect(home: string, as?: string) {
      connect(home, undefined, as);
      await settled();
    },
    feeds,
    storage,
    secrets,
    provider,
    handlers,
    visible(value: boolean) {
      view.visible = value;
      visibility();
    },
  };
}

test("Watch shares the entity pins, scopes navigation to the home, and pauses while hidden", async () => {
  const h = host();
  const ids = ["script.leave", "automation.porch"];
  for (const id of ids) await h.tree.watched.toggle(id);
  assert.equal(h.feeds.length, 0);
  h.visible(true);
  const [feed] = h.feeds;
  assert.deepEqual(feed.fields, { entity_ids: ids });
  const [script, automation] = h.provider.getChildren();
  assert.equal(
    (await h.provider.getTreeItem(script)).description,
    "connecting",
  );
  feed.send({
    a: { "script.leave": { s: "off" }, "automation.porch": { s: "on" } },
  });
  const item = await h.provider.getTreeItem(script);
  assert.equal(item.description, "Idle");
  assert.equal(item.contextValue, "spook.watchPin.managed");
  assert.equal(
    (await h.provider.getTreeItem(automation)).description,
    "Enabled",
  );
  assert.equal(
    (await h.provider.getTreeItem(automation)).contextValue,
    "spook.watchPin",
  );
  const [generation, id] = item.command!.arguments!;
  assert.equal(h.tree.clicked(generation, id)?.id, ids[0]);
  h.visible(false);
  assert.ok(feed.stopped);
  h.connect("apartment");
  assert.equal(h.tree.clicked(generation, id), undefined);
  assert.deepEqual(h.provider.getChildren(), []);
  h.connect("house");
  await h.handlers["spook.removeWatch"](script);
  assert.deepEqual(h.tree.watched.ids(), ids);
  const [restored] = h.provider.getChildren();
  await Promise.all(
    [1, 2].map(() => h.handlers["spook.removeWatch"](restored)),
  );
  assert.deepEqual(h.tree.watched.ids(), [ids[1]]);
});

test("Watch announces the actual feed status and available entity actions once", async () => {
  const h = host();
  await h.tree.watched.add("script.leave");
  h.visible(true);
  const [row] = h.provider.getChildren();
  const label = async () =>
    (await h.provider.getTreeItem(row)).accessibilityInformation!.label;
  assert.equal(
    await label(),
    "script.leave, connecting, Inspect Entity, Open Definition",
  );
  h.feeds[0].send({
    a: { "script.leave": { s: "on", a: { friendly_name: "Leave" } } },
  });
  const live = await label();
  assert.match(live, /Leave, script\.leave, Running/);
  assert.equal(live.split("Running").length, 2);
  assert.match(live, /Inspect Entity, Open Definition/);
  h.visible(false);
  assert.match(await label(), /paused/);
  assert.doesNotMatch(await label(), /Running/);
});

test("a template without a name is announced by its place, never by its source or details", async () => {
  const h = host("{{ private_name }}");
  h.visible(true);
  const row = await h.add();
  const label = async () =>
    (await h.provider.getTreeItem(row)).accessibilityInformation!.label;
  assert.equal(await label(), "Template 1, Connecting…, Pause Template Watch");
  h.feeds[0].send({ result: { location: "Private room" } });
  assert.equal(await label(), "Template 1, 1 field, Pause Template Watch");
  h.feeds[0].send({ result: "{{ private_name }}" });
  assert.equal(
    await label(),
    "Template 1, Rendered text, Pause Template Watch",
  );
  h.feeds[0].send({ error: "Private error" });
  assert.equal(await label(), "Template 1, Unavailable, Pause Template Watch");

  window.showInputBox = () => "Hall";
  await h.handlers["spook.renameWatchTemplate"](row);
  h.feeds[0].send({ result: 12 });
  assert.equal(await label(), "Hall, Template, 12, Pause Template Watch");
  await h.handlers["spook.pauseWatchTemplate"](row);
  assert.equal(await label(), "Hall, Template, Paused, Resume Template Watch");
});

test("adding asks once, says that it stays, and needs trust", async () => {
  const h = host();
  workspace.isTrusted = false;
  await h.add();
  workspace.isTrusted = true;
  window.activeTextEditor.document.uri.path = "/secrets.yaml";
  await h.add();
  window.activeTextEditor.document.uri.path = "/script.yaml";
  const asked: string[] = [];
  window.showInformationMessage = (
    message: string,
    { detail }: { detail: string },
  ) => void asked.push(message + " " + detail);
  await h.add();
  assert.deepEqual(h.rows(), []);
  assert.equal(h.secrets.size, 0);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^Send this template to house/);
  assert.match(asked[0], /until you remove it or sign out/);
  assert.match(asked[0], /goes on after a restart/);

  let prompts = 0;
  window.showInformationMessage = () => {
    prompts++;
    return "Watch";
  };
  await h.add();
  await h.add();
  assert.equal(prompts, 1);
  assert.equal(h.rows().length, 1);
  assert.equal(h.secrets.size, 1);
  assert.equal(h.storage.size, 0);
});

test("a closed list asks nothing, and a late result is not shown", async () => {
  const h = host();
  await h.add();
  assert.equal(h.feeds.length, 0);
  h.visible(true);
  assert.equal(h.feeds.length, 1);
  const [feed] = h.feeds;
  assert.equal(feed.type, "render_template");
  feed.send({ result: "on" });
  assert.deepEqual(await h.described(), ["on"]);
  await settled();
  h.visible(false);
  assert.ok(feed.stopped);
  h.visible(true);
  feed.send({ result: "stale" });
  assert.deepEqual(await h.described(), ["Connecting…"]);
});

test("watch decodes the whole scalar at a linked cursor and preserves explicit fragments", async () => {
  const text = "message: >-\n  Hall\n  {{ states('light.hall') }}\n";
  const h = host(text, 50);
  const add = h.handlers["spook.watchTemplate"];
  h.visible(true);
  const editor = window.activeTextEditor;
  const start = 50 + text.indexOf("{{");
  editor.selection = selection(start);
  const guard = {
    uri: editor.document.uri.toString(),
    version: 1,
    start,
    end: start,
  };
  await add(guard);
  const fragment = "{{ states('light.hall') }}";
  const end = start + fragment.length;
  editor.selection = selection(start, end);
  await add({ ...guard, end });
  await settled();
  assert.deepEqual(
    h.feeds.map((feed) => feed.fields),
    ["Hall " + fragment, fragment].map((template) => ({
      template,
      strict: true,
      report_errors: true,
      timeout: 2,
    })),
  );
  assert.equal(h.storage.size, 0);
});

test("the right-click menu watches the template in its own file only", async () => {
  const text = "message: '{{ 1 }}'";
  const h = host(text, 80);
  h.visible(true);
  window.activeTextEditor.selection = selection(80 + text.indexOf("{{"));
  const file = (address: string) =>
    Object.assign(new Uri(), { toString: () => address });

  const add = h.handlers["spook.watchTemplate"];
  await add(file("file:///other.yaml"));
  assert.equal(h.feeds.length, 0);

  await add(file("file:///test.yaml"));
  assert.deepEqual(
    h.feeds.map((feed) => feed.fields),
    [{ template: "{{ 1 }}", strict: true, report_errors: true, timeout: 2 }],
  );
});

test("reject malformed and stale watch actions before asking to send", async () => {
  const text = "message: '{{ 1 }}'";
  const h = host(text, 80);
  const start = 80 + text.indexOf("1");
  window.activeTextEditor.selection = selection(start);
  const guard = { uri: "file:///test.yaml", version: 1, start, end: start };
  let prompts = 0;
  window.showInformationMessage = () => {
    prompts++;
    return "Watch";
  };
  const add = h.handlers["spook.watchTemplate"];
  for (const invalid of [
    null,
    [],
    {},
    false,
    { ...guard, uri: "file:///other.yaml" },
    { ...guard, version: 2 },
    { ...guard, start: start - 80 },
    { ...guard, end: start + 1 },
    { ...guard, start: String(start) },
  ])
    await add(invalid);
  assert.equal(prompts, 0);
  assert.deepEqual(h.provider.getChildren(), []);
  await add();
  assert.equal(prompts, 1);
  assert.equal(h.provider.getChildren().length, 1);
});

test("recheck editor, selection, trust and source after resolution and consent", async () => {
  for (const phase of ["resolve", "confirm"]) {
    for (const change of [
      "home",
      "trust",
      "source",
      "version",
      "cursor",
      "editor",
      "closed",
    ]) {
      const h = host('value: "{{ 1 }}"');
      h.visible(true);
      const editor = window.activeTextEditor;
      editor.selection = selection(11);
      function invalidate() {
        switch (change) {
          case "home":
            h.connect("other");
            break;
          case "trust":
            workspace.isTrusted = false;
            break;
          case "source":
            h.source.current = () => false;
            break;
          case "version":
            editor.document.version++;
            break;
          case "cursor":
            editor.selection = selection(12);
            break;
          case "editor":
            window.activeTextEditor = undefined;
            break;
          case "closed":
            editor.document.isClosed = true;
            break;
        }
      }
      let prompts = 0;
      window.showInformationMessage = () => {
        prompts++;
        invalidate();
        return "Watch";
      };
      const pending = h.handlers["spook.watchTemplate"]();
      if (phase === "resolve") invalidate();
      await pending;
      assert.equal(prompts, phase === "resolve" ? 0 : 1, change);
      assert.deepEqual(h.provider.getChildren(), [], change);
      assert.equal(h.feeds.length, 0);
    }
  }
});

test("cursor watch skips comments, secrets, non-templates and oversized scalars", async () => {
  for (const text of [
    "value: ok # {{ 1 }}",
    "value: !secret '{{ name }}'",
    "value: plain",
    "value: '{{ 1 }} !secret foo'",
    "value: '{{ 1 }}" + "x".repeat(4096) + "'",
  ]) {
    const h = host(text);
    window.activeTextEditor.selection = selection(text.length - 2);
    await h.handlers["spook.watchTemplate"]();
    assert.deepEqual(h.provider.getChildren(), []);
  }
});

test("ten watches are back and running after a restart, in their order, and a paused one stays paused", async () => {
  const chain = keychain();
  const before = host(undefined, 0, { chain });
  before.visible(true);
  const templates = Array.from({ length: 10 }, (_, i) => `{{ ${i} }}`);
  for (const template of templates) await before.add(template);
  window.showInputBox = () => "Second";
  await before.handlers["spook.renameWatchTemplate"](before.rows()[1]);
  await before.handlers["spook.pauseWatchTemplate"](before.rows()[2]);
  await before.handlers["spook.moveWatchDown"](before.rows()[0]);
  before.feeds.at(-1)!.send({ result: "private result" });
  assert.doesNotMatch(JSON.stringify([...chain.kept]), /private result/);

  let messages = 0;
  const after = host(undefined, 0, { chain });
  window.showInformationMessage = () => void messages++;
  after.visible(true);
  await settled();
  const order = [1, 0, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => templates[i]);
  assert.deepEqual(
    (await after.drawn()).map((item) => item.label),
    ["Second", ...order.slice(1)],
  );
  assert.deepEqual(
    after.rendered(),
    order.filter((_, i) => i !== 2),
  );
  assert.equal(messages, 0);
  const items = await after.drawn();
  assert.equal(items[2].description, "Paused");
  assert.equal(items[2].contextValue, "spook.watchPaused");
  assert.equal(items[0].contextValue, "spook.watchTemplate");

  await after.handlers["spook.resumeWatchTemplate"](after.rows()[2]);
  await settled();
  assert.equal(after.rendered().at(-1), templates[2]);
  assert.equal(messages, 0);
});

test("a list that is closed at the start reads nothing, and starts when it opens", async () => {
  const chain = keychain();
  await host(undefined, 0, { chain }).add();
  const h = host(undefined, 0, { chain, connected: false });
  h.safe.get = async () => assert.fail("unexpected read");
  await h.reconnect("house");
  assert.deepEqual(h.rows(), []);
  h.safe.get = chain.window().get;
  h.visible(true);
  await settled();
  assert.equal(h.rows().length, 1);
  assert.equal(h.feeds.length, 1);
});

test("watches belong to one home, and come back with it", async () => {
  const h = host();
  h.visible(true);
  await h.add();
  await h.reconnect("apartment");
  assert.ok(h.feeds[0].stopped);
  assert.deepEqual(h.rows(), []);
  assert.equal(h.feeds.length, 1);
  await h.reconnect("house");
  assert.equal(h.rows().length, 1);
  assert.equal(h.feeds.length, 2);
  await h.handlers["spook.removeWatch"](h.rows()[0]);
  assert.ok(h.feeds[1].stopped);
  assert.equal(h.secrets.size, 0);
  await h.reconnect("apartment");
  await h.reconnect("house");
  assert.deepEqual(h.rows(), []);
});

test("another account on the same home has to resume a template first", async () => {
  const h = host();
  h.visible(true);
  await h.add();
  const kept = [...h.secrets.values()][0];
  await h.reconnect("house", "b2");
  assert.ok(h.feeds[0].stopped);
  assert.equal(h.feeds.length, 1);
  const [item] = await h.drawn();
  assert.equal(item.description, "Paused · Added with another account");
  assert.equal(item.contextValue, "spook.watchPaused");
  // Whoever says yes can see to what.
  assert.match(String(item.tooltip), /light\.hall/);
  assert.equal([...h.secrets.values()][0], kept);

  // Nothing changed for the account that added it.
  await h.reconnect("house", "a1");
  assert.equal(h.feeds.length, 2);
  await h.reconnect("house", "b2");
  await h.handlers["spook.resumeWatchTemplate"](h.rows()[0]);
  await settled();
  assert.equal(h.feeds.length, 3);
  await h.reconnect("house", "a1");
  assert.equal(h.feeds.length, 4);
});

test("an empty name shows the template again, and a cancelled one changes nothing", async () => {
  const h = host("{{ 1 }}");
  h.visible(true);
  const row = await h.add();
  const rename = h.handlers["spook.renameWatchTemplate"];
  const label = async () => (await h.provider.getTreeItem(row)).label;
  let validate!: (value: string) => string | undefined;
  window.showInputBox = (options: { validateInput: typeof validate }) => {
    validate = options.validateInput;
    return " Hall ";
  };
  await rename(row);
  assert.equal(await label(), "Hall");
  assert.equal(validate(""), undefined);
  assert.ok(validate("$(key)"));
  window.showInputBox = () => undefined;
  await rename(row);
  assert.equal(await label(), "Hall");
  window.showInputBox = () => " ";
  await rename(row);
  assert.equal(await label(), "{{ 1 }}");
  assert.doesNotMatch([...h.secrets.values()][0], /name/);
  assert.equal(h.feeds.length, 1);
});

test("an untrusted workspace reads and sends nothing until it is trusted", async () => {
  const chain = keychain();
  await host(undefined, 0, { chain }).add();
  const h = host(undefined, 0, { chain });
  workspace.isTrusted = false;
  h.visible(true);
  await settled();
  assert.deepEqual(h.rows(), []);
  assert.equal(h.feeds.length, 0);
  h.trust();
  await settled();
  assert.equal(h.rows().length, 1);
  assert.equal(h.feeds.length, 1);
});

test("two windows show the same list, and neither brings something back", async () => {
  const chain = keychain();
  const left = host(undefined, 0, { chain });
  const right = host(undefined, 0, { chain });
  left.visible(true);
  right.visible(true);
  await settled();
  const labels = async (h: typeof left) =>
    (await h.drawn()).map((item) => item.label);
  async function both(expected: string[]) {
    await settled();
    assert.deepEqual(await labels(left), expected);
    assert.deepEqual(await labels(right), expected);
  }

  await left.add("{{ 1 }}");
  await both(["{{ 1 }}"]);
  window.activeTextEditor.selection = selection(0, 7);
  await right.add("{{ 2 }}");
  await left.add("{{ 3 }}");
  await both(["{{ 1 }}", "{{ 2 }}", "{{ 3 }}"]);
  const running = left.feeds.length;

  window.showInputBox = () => "Two";
  await right.handlers["spook.renameWatchTemplate"](right.rows()[1]);
  await left.handlers["spook.moveWatchUp"](left.rows()[1]);
  await both(["Two", "{{ 1 }}", "{{ 3 }}"]);

  // At the same time, about different rows.
  await Promise.all([
    left.handlers["spook.removeWatch"](left.rows()[1]),
    settled().then(() =>
      right.handlers["spook.pauseWatchTemplate"](right.rows()[0]),
    ),
  ]);
  await both(["Two", "{{ 3 }}"]);
  assert.equal((await left.drawn())[0].description, "Paused");
  // What goes on did not start again.
  assert.equal(left.feeds.length, running);
  assert.equal(left.feeds.at(-1)!.stopped, false);
});

test("a rename of a watch that is gone or has a new name changes nothing", async () => {
  const messages: string[] = [];
  for (const [there, message] of [
    [false, /removed elsewhere/],
    [true, /renamed elsewhere/],
  ] as const) {
    const h = host("{{ 1 }}");
    h.visible(true);
    const row = await h.add();
    const [[key, raw]] = h.secrets;
    const elsewhere = JSON.stringify([
      { ...JSON.parse(raw)[0], name: "Other window" },
    ]);
    window.showInputBox = () => {
      // This window did not hear of the change yet.
      if (there) h.secrets.set(key, elsewhere);
      else h.secrets.delete(key);
      return "Mine";
    };
    window.showInformationMessage = (text: string) => messages.push(text);
    await h.handlers["spook.renameWatchTemplate"](row);
    assert.match(messages.pop()!, message);
    assert.equal(h.secrets.get(key), there ? elsewhere : undefined);
    assert.deepEqual(
      (await h.drawn()).map((item) => item.label),
      there ? ["Other window"] : [],
    );
    await settled();
    assert.equal(h.feeds[0].stopped, !there);
  }
});

test("signing out during a save leaves nothing behind", async () => {
  const h = host();
  h.visible(true);
  await settled();
  const { store } = h.safe;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.safe.store = async (key, value) => {
    await pending;
    await store(key, value);
  };
  const adding = h.handlers["spook.watchTemplate"]();
  await settled();
  h.disconnect();
  const cleared = clearHomePins(h.context, "house");
  release();
  await Promise.all([adding, cleared]);
  await settled();
  assert.equal(h.secrets.size, 0);
  assert.deepEqual(h.rows(), []);
  assert.equal(h.feeds.length, 0);
  await h.reconnect("house");
  assert.deepEqual(h.rows(), []);
});

test("a rename that was open during signing out writes nothing", async () => {
  const h = host();
  h.visible(true);
  const row = await h.add();
  window.showInputBox = async () => {
    h.disconnect();
    await clearHomePins(h.context, "house");
    h.connect("house");
    await settled();
    return "Hall";
  };
  await h.handlers["spook.renameWatchTemplate"](row);
  assert.equal(h.secrets.size, 0);
  assert.deepEqual(h.rows(), []);
});

test("watches that cannot be read are not written over, and the list says so", async () => {
  const chain = keychain();
  await host(undefined, 0, { chain }).add();
  const [key] = chain.kept.keys();
  chain.kept.set(key, "private{");

  const h = host("{{ 1 }}", 0, { chain });
  h.visible(true);
  await settled();
  assert.match(h.view.message!, /could not be read/);
  assert.doesNotMatch(h.view.message!, /private/);
  await h.add();
  assert.equal(h.rows().length, 1);
  assert.equal(h.feeds.length, 1);
  assert.equal(chain.kept.get(key), "private{");
  assert.match(h.view.message!, /lasts until you close this window/);
});

test("reading is tried again with the next connection", async () => {
  const chain = keychain();
  await host(undefined, 0, { chain }).add();
  const h = host(undefined, 0, { chain });
  const { get } = h.safe;
  h.safe.get = async () => {
    throw new Error("locked");
  };
  h.visible(true);
  await settled();
  assert.match(h.view.message!, /could not be read/);
  h.safe.get = get;
  h.drop();
  await h.reconnect("house");
  assert.equal(h.rows().length, 1);
  assert.equal(h.view.message, undefined);
});

test("a browser without a place for secrets keeps watches until the tab closes", async () => {
  const h = host();
  h.safe.store = async () => {
    throw new Error("private");
  };
  h.visible(true);
  const row = await h.add();
  h.feeds[0].send({ result: 1 });
  assert.match(h.view.message!, /could not store your template watches/);
  await h.handlers["spook.pauseWatchTemplate"](row);
  h.drop();
  await h.reconnect("house");
  assert.deepEqual(await h.described(), ["Paused"]);
  assert.match(h.view.message!, /could not store your template watches/);
  assert.equal(h.secrets.size, 0);
});

test("a template that never ends does not hold up nine quick ones, and has a minute of rest", async (t) => {
  const chain = keychain();
  const before = host(undefined, 0, { chain });
  const templates = Array.from({ length: 10 }, (_, i) => `{{ ${i} }}`);
  for (const template of templates) await before.add(template);

  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const h = host(undefined, 0, { chain, answers: false });
  h.visible(true);
  await settled();
  // The first one is busy, and the others do not start at the same moment.
  assert.deepEqual(h.rendered(), templates.slice(0, 1));
  for (let i = 1; i < 10; i++) {
    t.mock.timers.tick(499);
    await settled();
    assert.equal(h.rendered().length, i);
    t.mock.timers.tick(1);
    await settled();
    assert.equal(h.rendered().length, i + 1);
  }
  assert.deepEqual(h.rendered(), templates);
});

test("heavy templates run once a minute, say so, and do not run more by closing the list", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const h = host("{{ 1 }}");
  h.visible(true);
  await h.add();
  t.mock.timers.tick(1000);
  h.feeds[0].send({ result: 1 });
  await settled();
  assert.ok(h.feeds[0].stopped);
  assert.deepEqual(await h.described(), ["1 · Once a minute"]);
  const [slow] = await h.drawn();
  assert.match(String(slow.tooltip), /takes long, so it runs once a minute/);
  assert.match(slow.accessibilityInformation!.label, /Once a minute/);

  t.mock.timers.tick(30_000);
  h.visible(false);
  h.visible(true);
  await settled();
  assert.equal(h.feeds.length, 1);
  assert.deepEqual(await h.described(), ["1 · Once a minute"]);
  t.mock.timers.tick(29_999);
  assert.equal(h.feeds.length, 1);
  t.mock.timers.tick(1);
  assert.equal(h.feeds.length, 2);

  // Quick this time, so it goes on as the others do.
  h.feeds[1].send({ result: 2 });
  await settled();
  assert.equal(h.feeds[1].stopped, false);
  assert.deepEqual(await h.described(), ["2"]);

  // Home Assistant has its own limit for one that listens to everything.
  const all = { all: true, entities: [], domains: [], time: false };
  h.feeds[1].send({ result: 3, listeners: all });
  await settled();
  assert.equal(h.feeds[1].stopped, false);
  assert.deepEqual(await h.described(), ["3 · Once a minute"]);
  assert.match(
    String((await h.drawn())[0].tooltip),
    /listens to everything, so it runs once a minute at most/,
  );
  h.visible(false);
  assert.ok(h.feeds[1].stopped);
  t.mock.timers.tick(120_000);
  assert.equal(h.feeds.length, 2);
  h.visible(true);
  assert.equal(h.feeds.length, 3);
  assert.deepEqual(await h.described(), ["Connecting…"]);
});

test("pausing a heavy one ends its rest, and resuming starts it right away", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const h = host("{{ 1 }}");
  h.visible(true);
  const row = await h.add();
  t.mock.timers.tick(2000);
  h.feeds[0].send({ result: 1 });
  await h.handlers["spook.pauseWatchTemplate"](row);
  t.mock.timers.tick(120_000);
  assert.equal(h.feeds.length, 1);
  await h.handlers["spook.resumeWatchTemplate"](row);
  assert.equal(h.feeds.length, 2);
});

test("watch preserves linked section breaks and omits synthetic final newlines", async () => {
  const text = "message: |+\n  {{ name }}";
  const prefix = "# linked\n";
  for (const ending of ["", "\r\n- alias: Next"]) {
    const h = host(text, prefix.length);
    Object.assign(h.source, { kind: "automation", documentEntities: () => [] });
    const editor = window.activeTextEditor;
    editor.document.getText = () => prefix + text + ending;
    h.visible(true);
    editor.selection = selection(prefix.length + text.indexOf("{"));
    await h.handlers["spook.watchTemplate"]();
    assert.deepEqual(h.feeds[0].fields, {
      template: ending ? "{{ name }}\n" : "{{ name }}",
      strict: true,
      report_errors: true,
      timeout: 2,
    });
  }
});

test("linked Watch pins identify YAML sources with Entities hidden and keep storage helpers out", async () => {
  const h = host();
  let requests = 0;
  const registry = targetRegistry({
    entities: [
      { id: "sensor.derived", integrations: ["template"] },
      { id: "input_boolean.yaml", integrations: ["input_boolean"] },
      { id: "input_boolean.storage", integrations: ["input_boolean"] },
      { id: "scene.night", integrations: ["homeassistant"] },
    ],
  });
  h.connect("linked", {
    targets: async () => {
      requests++;
      return registry;
    },
  } as unknown as HomeData);
  for (const id of [
    "sensor.derived",
    "input_boolean.yaml",
    "input_boolean.storage",
    "scene.night",
  ])
    await h.tree.watched.add(id);
  h.visible(true);
  h.feeds.at(-1)!.send({
    a: {
      "input_boolean.yaml": { s: "off", a: { editable: false } },
      "input_boolean.storage": { s: "off", a: { editable: true } },
    },
  });
  const contexts = async () =>
    Promise.all(
      h.provider
        .getChildren()
        .map(async (row) => (await h.provider.getTreeItem(row)).contextValue),
    );
  const pin = "spook.watchPin";
  assert.deepEqual(await contexts(), [pin, pin, pin, pin]);
  assert.equal(requests, 0);
  h.links.active = true;
  h.watch.refreshLinks();
  const yaml = pin + ".yaml";
  assert.deepEqual(await contexts(), [yaml, yaml, pin, yaml]);
  assert.equal(requests, 1);
  h.links.active = false;
  h.watch.refreshLinks();
  assert.deepEqual(await contexts(), [pin, pin, pin, pin]);
  h.visible(false);
});

test("discard a pending Watch definition after changing homes", async () => {
  const h = host();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  h.connect("old", {
    targets: async () => {
      await pending;
      return targetRegistry({
        entities: [{ id: "sensor.derived", integrations: ["template"] }],
      });
    },
  } as unknown as HomeData);
  h.links.active = true;
  await h.tree.watched.add("sensor.derived");
  h.visible(true);
  const [old] = h.provider.getChildren();
  const row = h.provider.getTreeItem(old);
  h.connect("new");
  await h.tree.watched.add("sensor.derived");
  finish();
  assert.equal((await row).label, "Disconnected");
  assert.equal(h.tree.selected(old), undefined);
  assert.equal(h.tree.leaf("sensor.derived")?.source, undefined);
  h.visible(false);
});

test("a new reading renews its row, and never the whole list", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host();
  await h.tree.watched.add("sensor.first");
  await h.add();
  h.visible(true);
  const rows = h.provider.getChildren();
  const renewed: unknown[] = [];
  h.provider.onDidChangeTreeData((value) => renewed.push(value));

  h.feeds[0].send({ a: { "sensor.first": { s: "21", a: {} } } });
  t.mock.timers.tick(1000);
  h.feeds
    .find(({ type }) => type === "render_template")!
    .send({ result: "on", listeners: {} });
  t.mock.timers.tick(1000);
  assert.ok(renewed.length >= 2);
  for (const value of renewed) assert.deepEqual(value, rows);

  // A row that goes does need the whole list.
  await h.handlers["spook.removeWatch"](rows[0]);
  assert.equal(renewed.at(-1), undefined);
});

test("Watch reorders entity rows without replacing their live subscription", async () => {
  const h = host();
  await h.tree.watched.add("sensor.first");
  await h.tree.watched.add("sensor.second");
  h.visible(true);
  const [first, second] = h.provider.getChildren();
  await h.handlers["spook.moveWatchUp"](second);
  assert.deepEqual(h.provider.getChildren(), [second, first]);
  await h.handlers["spook.moveWatchDown"](second);
  assert.deepEqual(h.provider.getChildren(), [first, second]);
  assert.equal(h.feeds.length, 1);
  assert.equal(h.feeds[0].stopped, false);
  await h.reconnect("other");
  await h.handlers["spook.moveWatchDown"](first);
  assert.deepEqual(h.provider.getChildren(), []);
});

test("watches stay while the home is away, say what was, and go on when it is back", async () => {
  const h = host();
  await h.tree.watched.add("light.hall");
  await h.tree.watched.add("light.porch");
  h.visible(true);
  h.feeds[0].send({ a: { "light.hall": { s: "on" } } });
  await h.handlers["spook.watchTemplate"]();
  h.feeds[1].send({ result: "warm" });
  const described = () =>
    Promise.all(
      h.provider
        .getChildren()
        .map(async (row) => (await h.provider.getTreeItem(row)).description),
    );
  const [hall, , template] = await described();
  assert.match(String(template), /warm/);

  h.drop();
  const past = await described();
  assert.equal(past[0], "Was " + hall);
  assert.equal(past[2], "Was " + template);
  assert.equal(h.feeds.length, 2);

  // Removing one is about this list, not about the home.
  await h.handlers["spook.removeWatch"](h.provider.getChildren()[1]);
  assert.deepEqual(h.tree.watched.ids(), ["light.hall"]);

  h.connect("house");
  assert.equal(h.feeds.length, 4);
  assert.deepEqual(await described(), ["Was " + hall, "Was " + template]);
  for (const { type, send } of h.feeds.slice(2))
    send(
      type === "render_template"
        ? { result: "cold" }
        : { a: { "light.hall": { s: "off" } } },
    );
  const [off, fresh] = await described();
  assert.match(String(fresh), /^(?!Was).*cold/);
  assert.doesNotMatch(String(off), /Was/);

  h.drop();
  h.disconnect();
  assert.deepEqual(h.provider.getChildren(), []);
});

test("moving a template keeps its result, and stops at the edges", async () => {
  const h = host();
  h.visible(true);
  const first = await h.add("{{ 1 }}");
  const second = await h.add("{{ 2 }}");
  h.feeds[0].send({ result: "one" });
  await h.handlers["spook.moveWatchUp"](second);
  assert.deepEqual(h.rows(), [second, first]);
  assert.equal((await h.described())[1], "one");
  await h.handlers["spook.moveWatchUp"](second);
  await h.handlers["spook.moveWatchDown"](first);
  assert.deepEqual(h.rows(), [second, first]);
  assert.equal(h.feeds.length, 2);
  assert.equal(h.feeds[0].stopped, false);
});

test("watches can be paused, resumed and removed while the home is away", async () => {
  const h = host();
  h.visible(true);
  const first = await h.add("{{ 1 }}");
  await h.add("{{ 2 }}");
  await h.add("{{ 3 }}");
  const third = h.rows()[2];
  await h.handlers["spook.pauseWatchTemplate"](third);
  await settled();
  for (const feed of h.feeds) feed.send({ result: "on" });
  h.drop();
  await h.handlers["spook.pauseWatchTemplate"](first);
  await h.handlers["spook.resumeWatchTemplate"](third);
  await h.handlers["spook.removeWatch"](h.rows()[1]);
  assert.deepEqual(await h.described(), ["Paused", "Disconnected"]);
  const asked = h.feeds.length;
  await h.reconnect("house");
  assert.deepEqual(h.rendered().slice(asked), ["{{ 3 }}"]);
});

test("a lost connection is not a mistake in the template", async () => {
  const h = host();
  h.visible(true);
  await h.add();
  h.feeds[0].send({ result: "warm" });
  h.drop();
  assert.deepEqual(await h.described(), ["Was warm"]);
  h.visible(false);
  h.visible(true);
  assert.deepEqual(await h.described(), ["Was warm"]);
});
