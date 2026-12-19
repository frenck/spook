import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { mock } from "node:test";
import type { ExtensionContext, TreeItem } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { issues, logs, translations } from "./fixtures.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {}, commands = {}, env = {}, workspace = {};
  export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
  export class ThemeIcon { constructor(id, color) { this.id = id; this.color = color } }
  export class ThemeColor { constructor(id) { this.id = id } }
  export class TreeItem {
    constructor(label, collapsibleState) {
      this.label = label;
      this.collapsibleState = collapsibleState ?? 0;
    }
  }
  export class EventEmitter {
    event = (listener) => { this.listener = listener };
    fire(value) { this.listener?.(value) }
    dispose() {}
  }
  export const Uri = {
    from: ({ scheme, authority = "", path = "" }) => ({
      scheme,
      authority,
      path,
      toString: () => scheme + "://" + authority + path,
    }),
    parse: (value) => ({ scheme: value.split(":")[0], href: value, toString: () => value }),
  };
`);
const vscode = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { registerDiagnostics } =
  await import("../../../src/editor/diagnostics/diagnostics.ts");
hooks.deregister();

type Node = object;
type Provider = {
  onDidChangeTreeData(listener: (value: unknown) => void): void;
  getChildren(node?: Node): Node[];
  getTreeItem(node: Node): TreeItem & {
    id?: string;
    description?: string;
    tooltip?: string;
    contextValue?: string;
    iconPath?: { id: string };
    command?: { command: string; arguments: unknown[] };
  };
};
type Handler = (...args: unknown[]) => unknown;

function gate<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (release = resolve));
  return { promise, release };
}

function host() {
  const handlers = new Map<string, Handler>();
  const requests: { home: string; type: string; fields?: unknown }[] = [];
  const answers = new Map<string, (home: string) => unknown>();
  const subscriptions: {
    home: string;
    event: string;
    send: (event: unknown) => void;
    stopped: boolean;
  }[] = [];
  const messages: string[] = [];
  const opened: string[] = [];
  const external: string[] = [];
  const clipboard: string[] = [];
  const content = new Map<string, (uri: unknown) => string>();
  const state = { visible: false, message: undefined as string | undefined };
  let visibility!: () => void;
  let provider!: Provider;
  let tree = 0;
  const contexts: [string, unknown][] = [];
  const changes: unknown[] = [];
  const picks: (string | undefined)[] = [];
  const inputs: (string | undefined)[] = [];
  const view = {
    get visible() {
      return state.visible;
    },
    get message() {
      return state.message;
    },
    set message(value: string | undefined) {
      state.message = value;
    },
    description: undefined as string | undefined,
    onDidChangeVisibility(listener: () => void) {
      visibility = listener;
      return { dispose() {} };
    },
    dispose() {},
  };
  vscode.window.createTreeView = (
    _: string,
    options: { treeDataProvider: Provider },
  ) => {
    tree++;
    provider = options.treeDataProvider;
    provider.onDidChangeTreeData((value) => changes.push(value));
    return view;
  };
  vscode.window.showInformationMessage = (message: string) => {
    messages.push(message);
  };
  vscode.window.showWarningMessage = vscode.window.showInformationMessage;
  vscode.window.setStatusBarMessage = () => {};
  vscode.window.showTextDocument = async (doc: { uri: string }) => {
    opened.push(doc.uri);
  };
  vscode.window.showQuickPick = async (choices: { label: string }[]) => {
    const wanted = picks.shift();
    return choices.find((choice) => choice.label === wanted);
  };
  vscode.window.showInputBox = async () => inputs.shift();
  vscode.workspace.registerTextDocumentContentProvider = (
    scheme: string,
    provider: { provideTextDocumentContent(uri: unknown): string },
  ) => {
    content.set(scheme, (uri) => provider.provideTextDocumentContent(uri));
    return { dispose() {} };
  };
  vscode.workspace.onDidCloseTextDocument = () => ({ dispose() {} });
  vscode.workspace.openTextDocument = async (uri: { toString(): string }) => ({
    uri: uri.toString(),
  });
  vscode.commands.registerCommand = (id: string, handler: Handler) => {
    handlers.set(id, handler);
    return { dispose() {} };
  };
  vscode.commands.executeCommand = async (id: string, ...args: unknown[]) => {
    if (id === "setContext") contexts.push([args[0] as string, args[1]]);
    else if (id === "spook.diagnostics.focus") {
      state.visible = true;
      visibility();
    }
  };
  vscode.env.language = "nl";
  vscode.env.clipboard = {
    writeText: async (text: string) => void clipboard.push(text),
  };
  vscode.env.openExternal = async (uri: { href: string }) => {
    external.push(uri.href);
    return true;
  };

  answers.set("repairs/list_issues", () => issues);
  answers.set("system_log/list", () => logs);
  answers.set("frontend/get_translations", () => translations);

  const remote = (name: string) => {
    const home = `https://${name}.test/`;
    return {
      name,
      home,
      client: {
        async request(type: string, fields?: unknown) {
          requests.push({ home, type, fields });
          const answer = answers.get(type);
          if (!answer)
            throw Object.assign(new Error("x"), { code: "unknown_command" });
          return answer(home);
        },
        async subscribe(
          type: string,
          fields: { event_type: string },
          send: (event: unknown) => void,
        ) {
          assert.equal(type, "subscribe_events");
          const subscription = {
            home,
            event: fields.event_type,
            send,
            stopped: false,
          };
          subscriptions.push(subscription);
          return () => {
            subscription.stopped = true;
          };
        },
      },
    } as unknown as Remote;
  };

  const update = registerDiagnostics({
    subscriptions: [],
  } as unknown as ExtensionContext);
  const command = (id: string) => handlers.get(id)!;
  return {
    update,
    provider: () => provider,
    view,
    remote,
    requests,
    answers,
    subscriptions,
    messages,
    opened,
    external,
    clipboard,
    contexts,
    changes,
    picks,
    inputs,
    command,
    handlers,
    treeCount: () => tree,
    content: (uri: unknown) => content.get("spook-diagnostic")!(uri),
    show(visible: boolean) {
      state.visible = visible;
      visibility();
    },
    roots: () => provider.getChildren(),
    describe: (node: Node) => provider.getTreeItem(node),
    rows: (node: Node) => provider.getChildren(node),
    async settle() {
      for (let index = 0; index < 8; index++)
        await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test("nothing is requested until the view is shown, and the tree reads well", async () => {
  const h = host();
  const home = h.remote("one");
  h.update(home);
  await h.settle();
  assert.equal(h.requests.length, 0);
  assert.equal(h.view.description, "one");
  assert.deepEqual(h.roots(), []);

  h.show(true);
  await h.settle();
  assert.deepEqual(h.requests.map((request) => request.type).sort(), [
    "frontend/get_translations",
    "repairs/list_issues",
    "system_log/list",
  ]);
  assert.equal(h.view.message, undefined);

  const [repairs, recent] = h.roots();
  assert.deepEqual(
    [h.describe(repairs), h.describe(recent)].map((item) => [
      item.id,
      item.label,
      item.description,
      item.collapsibleState,
    ]),
    [
      ["repairs", "Repairs", "2 · 1 ignored hidden", 2],
      ["logs", "Recent logs", "2", 1],
    ],
  );
  const rows = h.rows(repairs).map((row) => h.describe(row));
  assert.deepEqual(
    rows.map((row) => [
      row.label,
      row.description,
      row.contextValue,
      row.iconPath?.id,
    ]),
    [
      ["Hue bridge unreachable", "hue · Fixable", "spook.repair", "error"],
      [
        "The ZHA YAML configuration is being removed",
        "zha",
        "spook.repairWithLink",
        "warning",
      ],
    ],
  );
  const logRows = h.rows(recent).map((row) => h.describe(row));
  assert.equal(
    logRows[0].label,
    "Unable to reach https://[redacted]@bridge.local/api?token=[redacted]",
  );
  assert.equal(logRows[0].contextValue, "spook.logEntry");
  assert.equal(logRows[1].iconPath?.id, "warning");
  assert.doesNotMatch(JSON.stringify(logRows), /hunter2|abc123/);
  assert.equal(logRows[0].command?.command, "spook.showDiagnostic");
});

test("hiding the view stops listening; showing it again reloads", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  assert.equal(h.subscriptions.length, 2);
  assert.deepEqual(
    h.subscriptions.map((sub) => sub.event),
    ["repairs_issue_registry_updated", "system_log_event"],
  );

  h.show(false);
  await h.settle();
  assert.ok(h.subscriptions.every((sub) => sub.stopped));
  const before = h.requests.length;
  h.subscriptions[0].send({});
  await h.settle();
  assert.equal(h.requests.length, before);

  h.show(true);
  await h.settle();
  assert.ok(h.requests.length > before);
  assert.equal(h.subscriptions.length, 4);
});

test("events refresh once after a quiet moment", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const h = host();
    h.update(h.remote("one"));
    h.show(true);
    await h.settle();
    const before = h.requests.filter(
      (r) => r.type === "repairs/list_issues",
    ).length;
    for (let index = 0; index < 5; index++) h.subscriptions[1].send({});
    mock.timers.tick(1999);
    await h.settle();
    assert.equal(
      h.requests.filter((r) => r.type === "repairs/list_issues").length,
      before,
    );
    mock.timers.tick(1);
    await h.settle();
    assert.equal(
      h.requests.filter((r) => r.type === "repairs/list_issues").length,
      before + 1,
    );
  } finally {
    mock.timers.reset();
  }
});

test("a slow answer from the previous home never reaches the tree", async () => {
  const h = host();
  const first = h.remote("first");
  const second = h.remote("second");
  const slow = gate<unknown>();
  let reads = 0;
  h.answers.set("system_log/list", (home) =>
    home.includes("first") && ++reads > 1 ? slow.promise : [],
  );
  h.update(first);
  h.show(true);
  await h.settle();
  const [staleGroup] = h.roots();
  assert.equal(h.describe(staleGroup).label, "Repairs");

  // The first home is refreshing when the user connects to another one.
  void h.command("spook.refreshDiagnostics")();
  h.update(second);
  await h.settle();
  assert.equal(h.describe(h.roots()[1]).description, "Nothing to report");

  slow.release(logs);
  await h.settle();
  assert.equal(h.describe(h.roots()[1]).description, "Nothing to report");
  assert.equal(h.view.description, "second");
  assert.equal(h.describe(staleGroup).label, "Disconnected");
  assert.deepEqual(h.rows(staleGroup), []);
  assert.ok(
    h.subscriptions
      .filter((sub) => sub.home.includes("first"))
      .every((sub) => sub.stopped),
  );
});

test("click commands from before a home switch do nothing", async () => {
  const h = host();
  h.update(h.remote("first"));
  h.show(true);
  await h.settle();
  const row = h.rows(h.roots()[0])[0];
  const [generation, kind, id] = h.describe(row).command!.arguments;

  h.update(h.remote("second"));
  await h.settle();
  await h.command("spook.showDiagnostic")(generation, kind, id);
  assert.deepEqual(h.opened, []);
  assert.match(h.messages[0], /no longer in the list/);

  await h.command("spook.copyDiagnostic")(row);
  assert.deepEqual(h.clipboard, []);
});

test("an unavailable half says so, and both unavailable says it in the view", async () => {
  const h = host();
  h.answers.delete("repairs/list_issues");
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const [repairs, recent] = h.roots();
  const item = h.describe(repairs);
  assert.deepEqual(
    [item.description, item.iconPath?.id, item.collapsibleState],
    ["Unavailable", "circle-slash", 0],
  );
  assert.match(
    item.tooltip!,
    /^Repairs is not available on this home\. Refresh/,
  );
  assert.equal(h.describe(recent).description, "2");
  assert.equal(h.view.message, undefined);

  h.answers.delete("system_log/list");
  await h.command("spook.refreshDiagnostics")();
  await h.settle();
  assert.equal(
    h.view.message,
    "Repairs and logs are unavailable. Refresh to try again.",
  );
});

test("refresh reloads a visible view and shows a hidden one", async () => {
  const h = host();
  await h.command("spook.refreshDiagnostics")();
  assert.match(h.messages[0], /Connect to Home Assistant/);

  h.update(h.remote("one"));
  await h.command("spook.refreshDiagnostics")();
  await h.settle();
  assert.equal(h.view.visible, true);
  const loaded = h.requests.length;
  assert.ok(loaded > 0);

  await h.command("spook.refreshDiagnostics")();
  await h.settle();
  assert.equal(h.requests.length, loaded * 2);
});

test("filters hide warnings and ignored repairs and match text", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const filter = h.command("spook.filterDiagnostics");
  const summary = () => {
    const [repairs, recent] = h.roots();
    return [h.describe(repairs).description, h.describe(recent).description];
  };

  h.picks.push("Hide warnings");
  await filter();
  assert.deepEqual(summary(), ["1 · 1 ignored hidden", "1 of 2"]);
  assert.equal(h.view.message, "Filtered: warnings hidden");
  assert.deepEqual(h.contexts.at(-1), ["spook.diagnosticsFiltered", true]);

  h.picks.push("Show ignored repairs");
  await filter();
  // The ignored repair is a warning, so it stays hidden.
  assert.deepEqual(summary(), ["1 · 1 ignored", "1 of 2"]);

  h.picks.push("Filter by text…");
  h.inputs.push("  zzz  ");
  await filter();
  assert.deepEqual(summary(), ["Nothing matches", "Nothing matches"]);
  assert.equal(
    h.view.message,
    "Filtered: warnings hidden · showing ignored repairs · matching “zzz”",
  );

  // Cancelling the text box keeps what was there.
  h.picks.push("Change text filter…");
  h.inputs.push(undefined);
  await filter();
  assert.match(h.view.message!, /zzz/);

  h.picks.push("Clear filters");
  await filter();
  assert.deepEqual(summary(), ["2 · 1 ignored hidden", "2"]);
  assert.equal(h.view.message, undefined);
  assert.deepEqual(h.contexts.at(-1), ["spook.diagnosticsFiltered", false]);
});

test("a row opens a redacted read-only document, and can be copied", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const [, recent] = h.roots();
  const row = h.rows(recent)[0];
  const [generation, kind, id] = h.describe(row).command!.arguments;

  await h.command("spook.showDiagnostic")(generation, kind, id);
  assert.equal(h.opened.length, 1);
  assert.match(h.opened[0], /^spook-diagnostic:\/\/\d+\/logs\/entry\.log$/);
  const text = h.content({ toString: () => h.opened[0] });
  assert.match(text, /^Level: ERROR\n/);
  assert.doesNotMatch(text, /hunter2|abc123/);
  assert.match(
    h.content({ toString: () => "spook-diagnostic://99/gone.log" }),
    /no longer available/,
  );

  await h.command("spook.copyDiagnostic")(row);
  assert.equal(h.clipboard.length, 1);
  assert.equal(h.clipboard[0], text);
  await h.command("spook.copyDiagnostic")(recent);
  assert.equal(h.clipboard.length, 1);
  await h.command("spook.copyDiagnostic")({ forged: true });
  assert.equal(h.clipboard.length, 1);
});

test("links open Home Assistant pages and safe repair links only", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const [repairs, recent] = h.roots();
  const [hue, zha] = h.rows(repairs);

  await h.command("spook.openDiagnosticsInHome")(recent);
  await h.command("spook.openDiagnosticsInHome")();
  await h.command("spook.openRepairLink")(zha);
  await h.command("spook.openRepairLink")(hue);
  await h.command("spook.openRepairLink")(recent);
  assert.deepEqual(h.external, [
    "https://one.test/config/logs",
    "https://one.test/config/repairs",
    "https://www.home-assistant.io/integrations/zha",
  ]);

  h.update(undefined);
  await h.command("spook.openDiagnosticsInHome")();
  assert.equal(h.external.length, 3);
});

test("disconnecting empties the tree and stops listening", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  h.update(undefined);
  await h.settle();
  assert.deepEqual(h.roots(), []);
  assert.equal(h.view.description, undefined);
  assert.ok(h.subscriptions.every((sub) => sub.stopped));
});

test("Studio uses the configured browser address and rejects stale or invalid destinations", async () => {
  const h = host();
  const studio = {
    ...h.remote("studio"),
    home: "https://studio-code-server.invalid/",
  };
  let saved = "https://public.test/prefix/";
  vscode.workspace.getConfiguration = () => ({ get: () => saved });
  h.update(studio);
  h.show(true);
  await h.settle();
  const logs = h.roots()[1];
  const open = h.command("spook.openDiagnosticsInHome");
  await open(logs);
  saved = "https://invalid.invalid/";
  await open(logs);
  saved = "https://public.test/";
  const pending = open(logs);
  h.update(h.remote("next"));
  await pending;
  await open(logs);
  assert.deepEqual(h.external, ["https://public.test/prefix/config/logs"]);
});

test("switching homes drops cached details and cancels outstanding document previews", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const row = h.rows(h.roots()[1])[0];
  const args = h.describe(row).command!.arguments;
  const show = h.command("spook.showDiagnostic");
  await show(...args);
  const pending = show(...args);
  h.update(h.remote("two"));
  await pending;
  assert.equal(h.opened.length, 1);
  assert.match(
    h.content({ toString: () => h.opened[0] }),
    /no longer available/,
  );
});
