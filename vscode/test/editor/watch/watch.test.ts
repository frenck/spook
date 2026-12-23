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

function host(text = "{{ states('light.hall') }}", start = 0) {
  const storage = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  let onRead: (() => void) | undefined;
  const context = {
    subscriptions: [],
    secrets: {
      async get(key: string) {
        onRead?.();
        return secrets.get(key);
      },
      async store(key: string, value: string) {
        secrets.set(key, value);
      },
      async delete(key: string) {
        secrets.delete(key);
      },
    },
    globalState: {
      get: (key: string) => storage.get(key),
      async update(key: string, value: unknown) {
        storage.set(key, value);
      },
    },
  } as unknown as ExtensionContext;
  let provider!: {
    getChildren(): unknown[];
    getTreeItem(row: unknown): Promise<TreeItem>;
  };
  let visibility!: () => void;
  const view = {
    visible: false,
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
  function connect(home: string, data?: HomeData) {
    active = {
      home,
      name: home,
      client: {
        result: { capabilities: ["script.open"] },
        async subscribe(
          type: string,
          fields: unknown,
          send: (event: unknown) => void,
        ) {
          const feed = { type, fields, send, stopped: false };
          feeds.push(feed);
          return () => {
            feed.stopped = true;
          };
        },
      },
    } as unknown as Remote;
    tree.connect(active, data);
    watch.update(active);
  }
  connect("house");
  return {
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
    async reconnect(home: string) {
      // Lookup hashes the home asynchronously before reading SecretStorage.
      const read = new Promise<void>((resolve) => {
        onRead = resolve;
      });
      connect(home);
      await read;
      onRead = undefined;
      await setImmediate();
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

test("template labels distinguish temporary watches without reading source or tooltip details", async () => {
  const h = host("{{ private_name }}");
  h.visible(true);
  await h.handlers["spook.watchTemplate"]();
  const [row] = h.provider.getChildren();
  const label = async () =>
    (await h.provider.getTreeItem(row)).accessibilityInformation!.label;
  assert.equal(
    await label(),
    "Temporary template 1, Connecting…, Save Template Watch",
  );
  h.feeds[0].send({ result: { location: "Private room" } });
  assert.equal(
    await label(),
    "Temporary template 1, 1 field, Save Template Watch",
  );
  h.feeds[0].send({ result: "{{ private_name }}" });
  assert.doesNotMatch(await label(), /private_name/);
  h.feeds[0].send({ error: "Private error" });
  assert.equal(
    await label(),
    "Temporary template 1, Unavailable, Save Template Watch",
  );
  window.showInputBox = () => "Hall";
  await h.handlers["spook.pinWatchTemplate"](row);
  h.feeds[0].send({ result: 12 });
  assert.equal(await label(), "Hall, saved template, 12, Pause Template Watch");
  await h.handlers["spook.pauseWatchTemplate"](row);
  assert.equal(
    await label(),
    "Hall, saved template, Paused, Resume Template Watch",
  );
});

test("selected templates require trust and consent, never persist, and discard late results", async () => {
  const h = host();
  const add = h.handlers["spook.watchTemplate"];
  workspace.isTrusted = false;
  await add();
  workspace.isTrusted = true;
  window.activeTextEditor.document.uri.path = "/secrets.yaml";
  await add();
  window.activeTextEditor.document.uri.path = "/script.yaml";
  window.showInformationMessage = () => undefined;
  await add();
  assert.deepEqual(h.provider.getChildren(), []);
  window.showInformationMessage = () => "Watch";
  await add();
  await add();
  assert.equal(h.storage.size, 0);
  assert.equal(h.secrets.size, 0);
  assert.equal(h.feeds.length, 0);
  h.visible(true);
  assert.equal(h.feeds.length, 1);
  const [feed] = h.feeds;
  assert.equal(feed.type, "render_template");
  const [row] = h.provider.getChildren();
  feed.send({ result: "on" });
  assert.equal((await h.provider.getTreeItem(row)).description, "on");
  h.visible(false);
  assert.ok(feed.stopped);
  h.visible(true);
  feed.send({ result: "stale" });
  assert.equal((await h.provider.getTreeItem(row)).description, "Connecting…");
  h.connect("other");
  assert.ok(h.feeds[1].stopped);
  assert.deepEqual(h.provider.getChildren(), []);
  h.connect("house");
  assert.deepEqual(h.provider.getChildren(), []);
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
  assert.deepEqual(
    h.feeds.map((feed) => feed.fields),
    ["Hall " + fragment, fragment].map((template) => ({
      template,
      strict: true,
      report_errors: true,
      timeout: 1,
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
    [{ template: "{{ 1 }}", strict: true, report_errors: true, timeout: 1 }],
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

test("named templates stay private to their home and restore paused until explicitly resumed", async () => {
  const h = host();
  h.visible(true);
  await h.handlers["spook.watchTemplate"]();
  const [session] = h.provider.getChildren();
  assert.equal(
    (await h.provider.getTreeItem(session)).contextValue,
    "spook.watchTemplate",
  );
  let prompts = 0;
  window.showInputBox = async () => {
    prompts++;
    return "Hall light";
  };
  h.feeds[0].send({ result: "private result" });
  await h.handlers["spook.pinWatchTemplate"](session);
  assert.equal(prompts, 1);
  assert.equal(h.storage.size, 0);
  assert.ok(h.secrets.size);
  const [saved] = h.provider.getChildren();
  const item = await h.provider.getTreeItem(saved);
  assert.equal(item.label, "Hall light");
  assert.equal(item.contextValue, "spook.watchSaved");
  assert.equal(h.feeds.length, 1);
  assert.doesNotMatch(JSON.stringify([...h.secrets]), /private result/);

  await h.reconnect("apartment");
  assert.ok(h.feeds[0].stopped);
  assert.deepEqual(h.provider.getChildren(), []);
  await h.reconnect("house");
  const [restored] = h.provider.getChildren();
  assert.ok(restored);
  const paused = await h.provider.getTreeItem(restored);
  assert.equal(paused.label, "Hall light");
  assert.equal(paused.description, "Paused");
  assert.equal(paused.contextValue, "spook.watchPaused");
  h.visible(false);
  h.visible(true);
  assert.equal(h.feeds.length, 1);

  const resume = h.handlers["spook.resumeWatchTemplate"];
  window.showInformationMessage = () => undefined;
  await resume(restored);
  assert.equal(h.feeds.length, 1);
  window.showInformationMessage = (...args: unknown[]) => {
    assert.ok(args.includes("Resume"));
    return "Resume";
  };
  await resume(restored);
  assert.equal(h.feeds.length, 2);
  assert.deepEqual(h.feeds[1].fields, h.feeds[0].fields);
  await h.handlers["spook.pauseWatchTemplate"](restored);
  assert.ok(h.feeds[1].stopped);
  assert.equal((await h.provider.getTreeItem(restored)).description, "Paused");

  await h.handlers["spook.removeWatch"](restored);
  assert.equal(h.secrets.size, 0);
  assert.deepEqual(h.provider.getChildren(), []);
  await h.reconnect("apartment");
  await h.reconnect("house");
  assert.deepEqual(h.provider.getChildren(), []);
  assert.equal(h.feeds.length, 2);
  assert.equal(h.storage.size, 0);
});

test("a stale rename cannot recreate a deleted watch or keep its feed running", async () => {
  const h = host();
  h.visible(true);
  await h.handlers["spook.watchTemplate"]();
  const [row] = h.provider.getChildren();
  window.showInputBox = () => "Hall";
  await h.handlers["spook.pinWatchTemplate"](row);
  window.showInputBox = () => {
    h.secrets.clear();
    return "New name";
  };
  const messages: string[] = [];
  window.showInformationMessage = (message: string) => messages.push(message);
  await h.handlers["spook.renameWatchTemplate"](row);
  assert.equal(h.secrets.size, 0);
  assert.deepEqual(h.provider.getChildren(), []);
  assert.ok(h.feeds[0].stopped);
  assert.match(messages[0], /removed elsewhere/);
});

test("stale rename and removal refresh the saved name before allowing a retry", async () => {
  for (const command of ["spook.renameWatchTemplate", "spook.removeWatch"]) {
    const h = host();
    h.visible(true);
    await h.handlers["spook.watchTemplate"]();
    const [row] = h.provider.getChildren();
    window.showInputBox = () => "Hall";
    await h.handlers["spook.pinWatchTemplate"](row);
    const [[key, raw]] = h.secrets;
    const renamed = raw.replace("Hall", "Other window");
    h.secrets.set(key, renamed);
    window.showInputBox = () => "My window";
    const messages: string[] = [];
    window.showInformationMessage = (message: string) => messages.push(message);
    await h.handlers[command](row);
    assert.equal(h.secrets.get(key), renamed);
    assert.equal((await h.provider.getTreeItem(row)).label, "Other window");
    assert.match(messages[0], /renamed elsewhere/);
    await h.handlers[command](row);
    if (command === "spook.removeWatch") {
      assert.equal(h.secrets.size, 0);
      assert.ok(h.feeds[0].stopped);
    } else {
      assert.equal(h.secrets.get(key), raw.replace("Hall", "My window"));
      assert.equal((await h.provider.getTreeItem(row)).label, "My window");
    }
  }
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
      timeout: 1,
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

test("saved templates keep their order and pause state without sending another render", async () => {
  const h = host("{{ 1 }}");
  h.visible(true);
  const add = async (n: number) => {
    h.source.text = "{{ " + n + " }}";
    await h.handlers["spook.watchTemplate"]();
    return h.provider.getChildren().at(-1);
  };
  const first = await add(1);
  const second = await add(2);
  const third = await add(3);
  window.showInputBox = () => "Second";
  await h.handlers["spook.pinWatchTemplate"](second);
  window.showInputBox = () => "First";
  await h.handlers["spook.pinWatchTemplate"](first);
  assert.deepEqual(h.provider.getChildren(), [second, first, third]);
  await h.handlers["spook.pauseWatchTemplate"](first);
  await h.handlers["spook.moveWatchDown"](second);
  await h.handlers["spook.moveWatchUp"](third);
  assert.deepEqual(h.provider.getChildren(), [first, second, third]);
  assert.equal((await h.provider.getTreeItem(first)).description, "Paused");
  assert.equal(h.feeds.length, 3);
  assert.equal(h.feeds[1].stopped, false);
  assert.equal(h.storage.size, 0);
  await h.reconnect("apartment");
  await h.reconnect("house");
  const items = await Promise.all(
    h.provider.getChildren().map((row) => h.provider.getTreeItem(row)),
  );
  assert.deepEqual(
    items.map((item) => item.label),
    ["First", "Second"],
  );
  assert.ok(items.every((item) => item.description === "Paused"));
  assert.equal(h.feeds.length, 3);
});
