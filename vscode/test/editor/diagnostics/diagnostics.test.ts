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
  getParent(node: Node): Node | undefined;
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

function host(openLocation?: Parameters<typeof registerDiagnostics>[1]) {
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
  const status = new Set<string>();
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
  const revealed: Node[] = [];
  const view = {
    async reveal(node: Node) {
      revealed.push(node);
    },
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
  vscode.window.setStatusBarMessage = (message: string) => {
    status.add(message);
    return { dispose: () => status.delete(message) };
  };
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

  const disposables: ExtensionContext["subscriptions"] = [];
  const { update, showLogs } = registerDiagnostics(
    { subscriptions: disposables } as ExtensionContext,
    openLocation,
  );
  const command = (id: string) => handlers.get(id)!;
  return {
    update,
    showLogs,
    dispose: () => disposables.forEach((item) => item.dispose()),
    revealed,
    provider: () => provider,
    view,
    remote,
    requests,
    answers,
    subscriptions,
    messages,
    opened,
    external,
    status,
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
      [
        "Hue bridge unreachable",
        "hue · Fixable",
        "spook.repair.integration",
        "error",
      ],
      [
        "The ZHA YAML configuration is being removed",
        "zha",
        "spook.repairWithLink.integration",
        "warning",
      ],
    ],
  );
  const logRows = h.rows(recent).map((row) => h.describe(row));
  assert.equal(
    logRows[0].label,
    "Unable to reach https://[redacted]@bridge.local/api?token=[redacted]",
  );
  assert.equal(logRows[0].contextValue, "spook.logEntry.integration");
  assert.equal(logRows[1].iconPath?.id, "warning");
  assert.doesNotMatch(JSON.stringify(logRows), /hunter2|abc123/);
  assert.equal(logRows[0].command?.command, "spook.showDiagnostic");
});

test("spoken diagnostics include severity, integration and counts without exposing private details", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const spoken = (node: Node) =>
    h.describe(node).accessibilityInformation?.label;
  const [repairs, recent] = h.roots();
  assert.equal(spoken(repairs), "Repairs, 2, 1 ignored hidden");
  assert.equal(spoken(recent), "Recent logs, 2");
  assert.equal(
    spoken(h.rows(repairs)[0]),
    "error, Hue bridge unreachable, hue, Fixable",
  );
  const [first, second] = h.rows(recent).map(spoken);
  assert.match(
    first!,
    /^ERROR, Unable to reach .*\[redacted\].*, hue, .*3 occurrences$/,
  );
  assert.doesNotMatch(first!, /hunter2|abc123|Traceback|Second try/);
  assert.match(second!, /^WARNING, Update of .*?, foo, .*1 occurrence$/);
  h.picks.push("Show ignored repairs");
  await h.command("spook.filterDiagnostics")();
  assert.ok(
    h
      .rows(h.roots()[0])
      .some((node) => spoken(node)?.match(/^warning, .*, mqtt, Ignored$/)),
  );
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
  assert.equal(item.accessibilityInformation?.label, "Repairs, Unavailable");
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
  assert.deepEqual(
    h.roots().map((node) => h.describe(node).accessibilityInformation?.label),
    ["Repairs, Nothing matches", "Recent logs, Nothing matches"],
  );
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
    "https://www.home-assistant.io/integrations/zha?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode",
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

test("logs filter by when they last happened, and the period survives other filters", async () => {
  // The fixture's newest entry is from 2025-12-19 10:00 UTC.
  mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: Date.parse("2025-12-19T10:30:00Z"),
  });
  try {
    const h = host();
    h.update(h.remote("one"));
    h.show(true);
    await h.settle();
    const logsSummary = () => h.describe(h.roots()[1]).description;

    h.picks.push("Filter logs by time…", "Last hour");
    await h.command("spook.filterDiagnostics")();
    assert.equal(logsSummary(), "1 of 2");
    assert.equal(h.view.message, "Filtered: logs from the last hour");
    assert.deepEqual(h.contexts.at(-1), ["spook.diagnosticsFiltered", true]);
    // Repairs have no time filter.
    assert.equal(h.describe(h.roots()[0]).description, "2 · 1 ignored hidden");

    h.picks.push("Hide warnings");
    await h.command("spook.filterDiagnostics")();
    assert.equal(
      h.view.message,
      "Filtered: warnings hidden · logs from the last hour",
    );

    mock.timers.tick(30 * 60 * 1000 + 500);
    assert.equal(logsSummary(), "1 of 2");
    mock.timers.tick(1);
    await h.settle();
    assert.equal(logsSummary(), "Nothing matches");

    // Cancelling keeps the period, choosing any time drops it.
    h.picks.push(undefined);
    await h.command("spook.filterDiagnosticsByTime")();
    assert.equal(logsSummary(), "Nothing matches");
    h.picks.push("Any time");
    await h.command("spook.filterDiagnosticsByTime")();
    assert.equal(logsSummary(), "1 of 2");
    assert.equal(h.view.message, "Filtered: warnings hidden");
  } finally {
    mock.timers.reset();
  }
});

test("a time filter picked for the previous home is not applied to the next", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const choose = gate<{ label: string } | undefined>();
  vscode.window.showQuickPick = async () => choose.promise;
  const pending = h.command("spook.filterDiagnosticsByTime")();
  h.update(h.remote("two"));
  await h.settle();
  choose.release({ label: "Last hour", period: "1h" } as { label: string });
  await pending;
  assert.equal(h.view.message, undefined);
  assert.equal(h.describe(h.roots()[1]).description, "2");
});

test("rows open the page of their integration in Home Assistant", async () => {
  const h = host();
  h.answers.set("system_log/list", () => [
    ...logs,
    { ...logs[0], name: "homeassistant.core", source: ["core.py", 1] },
    {
      ...logs[0],
      name: "homeassistant.components.homeassistant",
      source: ["components/homeassistant/__init__.py", 1],
    },
  ]);
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const [repairs, recent] = h.roots();
  const [hue, zha] = h.rows(repairs);
  const [light, foo, core, homeassistant] = h.rows(recent);
  assert.deepEqual(
    [core, homeassistant].map((row) => h.describe(row).contextValue),
    ["spook.logEntry", "spook.logEntry"],
  );

  const open = h.command("spook.openDiagnosticIntegration");
  for (const node of [hue, zha, light, foo, core, homeassistant, recent])
    await open(node);
  await open({ forged: true, row: { item: { integration: "hue" } } });
  await open();
  assert.deepEqual(h.external, [
    "https://one.test/config/integrations/integration/hue",
    "https://one.test/config/integrations/integration/zha",
    "https://one.test/config/integrations/integration/hue",
    "https://one.test/config/integrations/integration/foo",
  ]);

  // A row from before a home switch opens nothing on the next home.
  h.update(h.remote("two"));
  await h.settle();
  await open(light);
  assert.equal(h.external.length, 4);
});

async function reportedYaml() {
  const opened: { path: string; line: number }[] = [];
  const guards: (() => boolean)[] = [];
  const h = host(async (location, current) => {
    opened.push(location);
    guards.push(current);
  });
  h.answers.set("system_log/list", () => [
    {
      ...logs[0],
      message: [
        "Invalid config at packages/a.yaml, line 6: invalid option",
        "Invalid config at secrets.yaml, line 42",
      ],
      exception:
        'while parsing a block mapping\n  in "/config/packages/b.yaml", line 7, column 2',
    },
  ]);
  h.answers.set("repairs/list_issues", () => ({
    issues: [
      {
        ...issues.issues[1],
        translation_placeholders: {
          config_file: "/config/scripts.yaml",
          line: "12",
        },
      },
    ],
  }));
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const [repairs, logsGroup] = h.roots();
  return {
    h,
    opened,
    guards,
    open: h.command("spook.openReportedYaml"),
    log: h.rows(logsGroup)[0],
    repair: h.rows(repairs)[0],
  };
}

test("reported YAML opens a repair directly and offers safe log locations with cancellation", async () => {
  const { h, opened, guards, open, log, repair } = await reportedYaml();
  assert.equal(
    h.describe(repair).contextValue,
    "spook.repair.yaml.integration",
  );
  assert.equal(h.describe(log).contextValue, "spook.logEntry.yaml.integration");
  await open(repair);
  assert.deepEqual(opened, [{ path: "scripts.yaml", line: 12 }]);
  assert.ok(guards[0]());
  await open(log);
  await open({ locations: [{ path: "invented.yaml", line: 1 }] });
  assert.equal(opened.length, 1);
  h.picks.push("packages/b.yaml");
  await open(log);
  assert.deepEqual(opened[1], { path: "packages/b.yaml", line: 7 });
  assert.ok(guards[1]());
  h.update(undefined);
  assert.ok(guards.every((current) => !current()));
});

test("reported YAML discards pending picks when a refresh or home switch replaces the row", async () => {
  for (const switchHome of [false, true]) {
    const { h, opened, open, log, repair } = await reportedYaml();
    const pick = gate<unknown>();
    let selected: unknown;
    vscode.window.showQuickPick = (
      choices: { label: string; description: string }[],
    ) => {
      assert.deepEqual(
        choices.map(({ label, description }) => [label, description]),
        [
          ["packages/a.yaml", "Line 6"],
          ["packages/b.yaml", "Line 7"],
        ],
      );
      selected = choices[0];
      return pick.promise;
    };
    const pending = open(log);
    assert.ok(selected);
    if (switchHome) h.update(h.remote("two"));
    else await h.command("spook.refreshDiagnostics")();
    await h.settle();
    pick.release(selected);
    await pending;
    await open(repair);
    assert.deepEqual(opened, []);
  }
});

test("the reported YAML shortcut follows the linked detail snapshot only on its original home", async (t) => {
  const { h, opened, guards, open, repair } = await reportedYaml();
  await h.command("spook.showDiagnostic")(
    ...h.describe(repair).command!.arguments,
  );
  assert.match(
    h.opened[0],
    /^spook-diagnostic:\/\/\d+\/linked\/repairs\/repair.txt$/,
  );
  const uri = vscode.Uri.parse(h.opened[0]);
  vscode.window.activeTextEditor = { document: { uri } };
  t.after(() => {
    delete vscode.window.activeTextEditor;
  });
  await open();
  await open(uri);
  await open(
    vscode.Uri.parse("spook-diagnostic://999/linked/repairs/repair.txt"),
  );
  assert.deepEqual(opened, Array(2).fill({ path: "scripts.yaml", line: 12 }));
  assert.ok(guards.every((current) => current()));
  h.update(h.remote("two"));
  await h.settle();
  await open();
  await open(uri);
  assert.equal(opened.length, 2);
  assert.ok(guards.every((current) => !current()));
});

test("a failed check reveals its log once even when other entries arrived first", async () => {
  const h = host();
  const remote = h.remote("home");
  h.answers.set("system_log/list", () => [
    logs[0],
    {
      ...logs[1],
      message: [
        "The system cannot check_config because the configuration is not valid",
      ],
    },
  ]);
  h.update(remote);
  await h.showLogs(remote);
  await h.settle();
  assert.deepEqual(h.revealed, [h.rows(h.roots()[1])[1]]);
  await h.command("spook.refreshDiagnostics")();
  h.update(h.remote("other"));
  await h.showLogs(remote);
  await h.settle();
  assert.equal(h.revealed.length, 1);
});

async function nearExpiry() {
  const h = host();
  const boundary = (Date.now() - 15 * 60_000) / 1000;
  h.answers.set("system_log/list", () => [
    { ...logs[0], timestamp: boundary + 2 },
    { ...logs[1], timestamp: undefined, first_occurred: boundary + 1 },
  ]);
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  h.picks.push("Last 15 minutes");
  await h.command("spook.filterDiagnosticsByTime")();
  return h;
}

test("successive local expirations invalidate stale actions and in-flight previews without requests", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: Date.parse("2025-12-19T10:30:00Z"),
  });
  const h = await nearExpiry();
  const requests = h.requests.length;
  const rows = () => h.rows(h.roots()[1]);
  const old = rows()[1];
  const args = h.describe(old).command!.arguments;
  t.mock.timers.tick(1000);
  assert.equal(rows().length, 2);
  const showing = h.command("spook.showDiagnostic")(...args);
  t.mock.timers.tick(1);
  await showing;
  assert.equal(rows().length, 1);
  assert.equal(h.describe(old).label, "Disconnected");
  await h.command("spook.copyDiagnostic")(old);
  await h.command("spook.showDiagnostic")(...args);
  assert.deepEqual(h.clipboard, []);
  assert.deepEqual(h.opened, []);
  t.mock.timers.tick(1000);
  assert.equal(rows().length, 0);
  assert.equal(h.describe(h.roots()[1]).description, "Nothing matches");
  assert.equal(h.requests.length, requests);
});

test("hidden logs expire before the next refresh returns", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: Date.parse("2025-12-19T10:30:00Z"),
  });
  const h = await nearExpiry();
  const old = h.rows(h.roots()[1])[1];
  const delayed = gate<unknown>();
  h.answers.set("system_log/list", () => delayed.promise);
  h.show(false);
  const changes = h.changes.length;
  t.mock.timers.tick(1001);
  assert.equal(h.changes.length, changes);
  await h.command("spook.copyDiagnostic")(old);
  assert.deepEqual(h.clipboard, []);
  h.show(true);
  assert.equal(h.rows(h.roots()[1]).length, 1);
  t.mock.timers.tick(1000);
  assert.equal(h.rows(h.roots()[1]).length, 0);
  delayed.release([]);
  await h.settle();
});

test("switching homes, clearing the time range and disposal stop local expirations", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: Date.parse("2025-12-19T10:30:00Z"),
  });
  for (const action of ["switch", "clear", "dispose"]) {
    const h = await nearExpiry();
    if (action === "switch") h.update(h.remote("two"));
    if (action === "dispose") h.dispose();
    if (action === "clear") {
      h.picks.push("Any time");
      await h.command("spook.filterDiagnosticsByTime")();
    }
    await h.settle();
    const changes = h.changes.length;
    const requests = h.requests.length;
    t.mock.timers.tick(3000);
    assert.equal(h.changes.length, changes, action);
    assert.equal(h.requests.length, requests, action);
  }
});

test("filtering by integration narrows both trees and All integrations restores them locally", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const requests = h.requests.length;
  const filter = h.command("spook.filterDiagnostics");
  const counts = () => h.roots().map((root) => h.rows(root).length);
  assert.deepEqual(counts(), [2, 2]);

  h.picks.push("Filter by integration…", "Hue");
  await filter();
  assert.deepEqual(counts(), [1, 1]);
  for (const root of h.roots())
    assert.match(h.describe(h.rows(root)[0]).description!, /^hue\b/);
  assert.equal(h.view.message, "Filtered: integration hue");
  assert.deepEqual(h.contexts.at(-1), ["spook.diagnosticsFiltered", true]);

  h.picks.push("Filter by integration…", undefined);
  await filter();
  assert.deepEqual(counts(), [1, 1]);

  h.picks.push("Filter by integration…", "All integrations");
  await filter();
  assert.deepEqual(counts(), [2, 2]);
  assert.equal(h.view.message, undefined);
  assert.deepEqual(h.contexts.at(-1), ["spook.diagnosticsFiltered", false]);
  assert.equal(h.requests.length, requests);
});

test("an integration picked after switching homes cannot filter the new home", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const waiting = gate<unknown>();
  const ready = gate<{ label: string }>();
  vscode.window.showQuickPick = (choices: { label: string }[]) => {
    const filter = choices.find(
      (row) => row.label === "Filter by integration…",
    );
    if (filter) return filter;
    const hue = choices.find((row) => row.label === "Hue");
    assert.ok(hue);
    ready.release(hue);
    return waiting.promise;
  };
  const pending = h.command("spook.filterDiagnostics")();
  const hue = await ready.promise;
  h.update(h.remote("two"));
  await h.settle();
  waiting.release(hue);
  await pending;
  assert.equal(h.view.message, undefined);
  assert.deepEqual(
    h.roots().map((root) => h.rows(root).length),
    [2, 2],
  );
});

test("repair grouping keeps severity order, leaf actions and filtered counts", async () => {
  const h = host();
  const entity = { entity_id: "automation.hall" };
  h.answers.set("repairs/list_issues", () => ({
    issues: [
      ...issues.issues,
      {
        domain: "spook",
        issue_id: "missing_entity",
        severity: "warning",
        translation_placeholders: entity,
      },
      {
        domain: "automation",
        issue_id: "invalid_config",
        severity: "critical",
        translation_placeholders: entity,
      },
    ],
  }));
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const requests = h.requests.length;
  const filter = h.command("spook.filterDiagnostics");
  const groups = () => h.rows(h.roots()[0]);
  const labels = () => groups().map((node) => h.describe(node).label);
  const logs = () => h.rows(h.roots()[1]).map((node) => h.describe(node).id);
  const original = labels();
  const originalLogs = logs();
  assert.equal(original.length, 4);
  h.picks.push("Group repairs…", "By object");
  await filter();
  assert.deepEqual(labels(), [
    "automation.hall",
    "Integration · hue",
    "Integration · zha",
  ]);
  const group = groups()[0];
  assert.equal(h.describe(group).description, "2");
  assert.equal(
    h.describe(group).accessibilityInformation?.label,
    "automation.hall, 2 repairs",
  );
  const [first, second] = h.rows(group);
  assert.equal(h.provider().getParent(group), h.roots()[0]);
  assert.equal(h.provider().getParent(first), group);
  assert.equal(h.describe(first).label, "Invalid config");
  assert.equal(
    h.describe(first).accessibilityInformation?.label,
    "critical, Invalid config, automation",
  );
  assert.equal(h.describe(second).label, "Missing entity");
  await h.command("spook.showDiagnostic")(
    ...h.describe(first).command!.arguments,
  );
  assert.equal(h.opened.length, 1);
  h.picks.push("Group repairs…", "By severity");
  await filter();
  assert.deepEqual(labels(), ["Critical", "Errors", "Warnings"]);
  assert.deepEqual(
    groups().map((node) => h.describe(node).accessibilityInformation?.label),
    ["Critical, 1 repair", "Errors, 1 repair", "Warnings, 2 repairs"],
  );
  assert.equal(h.describe(groups()[2]).description, "2");
  assert.deepEqual(h.rows(group), []);
  assert.equal(h.describe(first).label, "Disconnected");
  assert.deepEqual(logs(), originalLogs);
  h.picks.push("Hide warnings");
  await filter();
  assert.deepEqual(labels(), ["Critical", "Errors"]);
  h.picks.push("Clear filters");
  await filter();
  assert.deepEqual(labels(), ["Critical", "Errors", "Warnings"]);
  h.picks.push("Group repairs…", "No grouping");
  await filter();
  assert.deepEqual(labels(), original);
  assert.equal(h.requests.length, requests);
});

test("time picker previews matching log entries with other filters and no new requests", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: Date.parse("2025-12-19T10:30:00Z"),
  });
  const h = await nearExpiry();
  const requests = h.requests.length;
  const fallback = h.describe(h.rows(h.roots()[1])[1]);
  assert.match(fallback.description!, /First seen /);
  h.picks.push("Hide warnings");
  await h.command("spook.filterDiagnostics")();
  t.mock.timers.tick(2001);
  vscode.window.showQuickPick = async (choices: { description?: string }[]) => {
    assert.deepEqual(
      choices.map((choice) => choice.description),
      [
        "1 log entry",
        "0 log entries · Current",
        "1 log entry",
        "1 log entry",
        "1 log entry",
      ],
    );
    return choices[2];
  };
  await h.command("spook.filterDiagnosticsByTime")();
  assert.equal(h.rows(h.roots()[1]).length, 1);
  assert.equal(h.requests.length, requests);
});

test("an unavailable log list does not imply zero matches in the time picker", async () => {
  const h = host();
  h.answers.set("system_log/list", () => null);
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  vscode.window.showQuickPick = async (choices: { description?: string }[]) => {
    assert.deepEqual(
      choices.map((choice) => choice.description),
      ["Current", undefined, undefined, undefined, undefined],
    );
  };
  await h.command("spook.filterDiagnosticsByTime")();
});

test("opening a repair keeps its title in the status bar and out of the browser URL", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const open = h.command("spook.openDiagnosticsInHome");
  await open(h.rows(h.roots()[0])[0]);
  assert.deepEqual(
    [...h.status],
    ["In Repairs, select “Hue bridge unreachable”"],
  );
  h.picks.push("Show ignored repairs");
  await h.command("spook.filterDiagnostics")();
  const ignored = h
    .rows(h.roots()[0])
    .find((row) => h.describe(row).description?.includes("Ignored"));
  assert.ok(ignored);
  await open(ignored);
  assert.deepEqual(
    [...h.status],
    ["In Repairs, show ignored issues and select “Legacy option”"],
  );
  assert.deepEqual(
    h.external,
    Array(2).fill("https://one.test/config/repairs"),
  );
  assert.deepEqual(h.messages, []);
  h.update(h.remote("two"));
  assert.equal(h.status.size, 0);
});

test("a failed browser launch or a home switch during launch never announces a repair", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const open = h.command("spook.openDiagnosticsInHome");
  const repair = h.rows(h.roots()[0])[0];
  vscode.env.openExternal = async () => false;
  await open(repair);
  assert.equal(h.status.size, 0);
  vscode.env.openExternal = async () => {
    h.update(h.remote("two"));
    return true;
  };
  await open(repair);
  assert.equal(h.status.size, 0);
});

test("a late browser launch cannot replace the most recent repair hint", async () => {
  const h = host();
  h.update(h.remote("one"));
  h.show(true);
  await h.settle();
  const open = h.command("spook.openDiagnosticsInHome");
  const [first, second] = h.rows(h.roots()[0]);
  const pending = gate<boolean>();
  const started = gate<boolean>();
  vscode.env.openExternal = () => {
    started.release(true);
    return pending.promise;
  };
  const earlier = open(first);
  await started.promise;
  vscode.env.openExternal = async () => true;
  await open(second);
  pending.release(true);
  await earlier;
  assert.deepEqual(
    [...h.status],
    ["In Repairs, select “The ZHA YAML configuration is being removed”"],
  );
});
