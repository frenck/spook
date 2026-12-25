import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext } from "vscode";
import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";
import { fakeRemote, services, type Call } from "./fixtures.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const StatusBarAlignment = {Left: 1};
  export const TextDocumentSaveReason = {Manual: 1, AfterDelay: 2};
  export class Range { constructor(...at) { this.at = at; } }
  export class MarkdownString {
    value = "";
    appendText(text) { this.value += text; return this; }
    appendMarkdown(text) { this.value += text; return this; }
  }
  export const Uri = {parse: (text) => ({
    toString: () => text,
    path: text.replace(/^[^:]+:\\/\\/[^/]*/, ""),
  })};
  const events = {};
  const on = (name) => (fn) => { events[name] = fn; return {dispose() {}}; };
  export const status = {show() {}, hide() {}};
  export const window = {createStatusBarItem: () => status};
  export const workspace = {
    events,
    textDocuments: [],
    fs: {},
    onDidOpenTextDocument: on("open"),
    onDidChangeTextDocument: on("change"),
    onWillSaveTextDocument: on("will"),
    onDidSaveTextDocument: on("save"),
  };
  export const commands = {
    ran: {},
    context: {},
    registerCommand(id, fn) { this.ran[id] = fn; },
    async executeCommand(_, key, value) { this.context[key] = value; },
  };
`);
const { commands, Uri, workspace, status } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { savedReload } =
  await import("../../../src/editor/operations/saved-reload.ts");
hooks.deregister();

const manual = 1;
const afterDelay = 2;
const folder = { uri: Uri.parse("spook-config://home/config") };

async function flush() {
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve));
}

function fixture(
  t: TestContext,
  files: Record<string, string> = {
    [configuration]:
      "automation: !include automations.yaml\nscript: !include scripts.yaml\n",
    "automations.yaml": "[]",
    "scripts.yaml": "{}",
  },
) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const texts: string[] = [];
  let visible = false;
  let text = "";
  Object.defineProperty(status, "text", {
    configurable: true,
    get: () => text,
    set(value: string) {
      text = value;
      texts.push(value);
    },
  });
  status.show = () => (visible = true);
  status.hide = () => (visible = false);
  status.command = undefined;
  workspace.textDocuments = [];

  let hear: ((event: unknown) => void) | undefined;
  let subscriptions = 0;
  function remoteOf(home?: string) {
    const { remote, calls } = fakeRemote(
      ({ type }: Call) => (type === "get_services" ? services : {}),
      home,
    );
    remote.client.subscribe = async (_type, _fields, fn) => {
      subscriptions++;
      hear = fn as typeof hear;
      return () => {
        subscriptions--;
      };
    };
    return { remote, calls };
  }
  const { remote, calls } = remoteOf();
  const state = {
    remote: remote as typeof remote | undefined,
    folder: folder as typeof folder | undefined,
  };

  const load = () =>
    project({
      async read(path) {
        return files[path];
      },
      async list(path) {
        const prefix = path ? path + "/" : "";
        const names = new Map<string, boolean>();
        for (const file of Object.keys(files)) {
          if (!file.startsWith(prefix)) continue;
          const [name, child] = file.slice(prefix.length).split("/");
          names.set(name, !!child);
        }
        return [...names].map(([name, directory]) => ({ name, directory }));
      },
    });

  const ran: unknown[] = [];
  let unreadable = 0;
  const saved = savedReload(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => state.remote,
    {
      folder: () => (state.remote ? (state.folder as never) : undefined),
      async project() {
        if (unreadable-- > 0) throw new Error("not now");
        return { data: await load(), current: () => true };
      },
    },
    {
      reload: async (names) => void ran.push(names),
      choose: async () => void ran.push("choose"),
      restart: async () => void ran.push("restart"),
    },
  );
  saved.changeHome(state.remote, undefined);

  function open(path: string) {
    const doc = {
      uri: Uri.parse(`${folder.uri}/${path}`),
      isDirty: false,
      getText: () => files[path],
    };
    workspace.textDocuments.push(doc);
    workspace.events.open(doc);
    return {
      save(after: string, reason = manual) {
        const change = () => workspace.events.change({ document: doc });
        files[path] = after;
        doc.isDirty = true;
        change();
        workspace.events.will({ document: doc, reason });
        // VS Code calls it clean before it says that it was saved.
        doc.isDirty = false;
        change();
        workspace.events.save(doc);
      },
    };
  }

  return {
    state,
    remote,
    remoteOf,
    calls,
    saved,
    ran,
    unreadable: (times: number) => (unreadable = times),
    texts,
    open,
    says: () => (visible ? text : undefined),
    listening: () => subscriptions,
    hear: (service: string, data = {}) =>
      hear?.({
        data: {
          domain: service.split(".")[0],
          service: service.split(".")[1],
          service_data: data,
        },
      }),
    async wait(ms = 300) {
      t.mock.timers.tick(ms);
      await flush();
    },
  };
}

const waiting = "$(refresh) Saved. Home Assistant has not read it yet. ";
const hall = "[{alias: Hall}]";

test("a save offers the reload that belongs to it, and never runs it", async (t) => {
  const { open, says, wait, ran, calls } = fixture(t);
  open("automations.yaml").save(hall);
  await wait();

  assert.equal(says(), waiting + "Reload Automations");
  assert.equal(commands.context["spook.reloadWaiting"], true);
  assert.match(
    status.accessibilityInformation.label,
    /^Saved\. .* Saved files: automations\.yaml\. Reload Automations$/,
  );
  assert.deepEqual(ran, []);
  assert.ok(calls.every(({ type }) => type === "get_services"));

  assert.equal(status.command, "spook.reloadSaved");
  await commands.ran["spook.reloadSaved"]();
  assert.deepEqual(ran, [["automation.reload"]]);
});

test("a file that is certainly not in the home says nothing", async (t) => {
  const { open, says, wait, state } = fixture(t);
  state.folder = undefined;
  open("automations.yaml").save(hall);
  await wait();
  assert.equal(says(), undefined);
});

test("several saves are one message for all of them", async (t) => {
  const { open, says, wait, texts } = fixture(t);
  open("automations.yaml").save(hall);
  open("scripts.yaml").save("hall: {sequence: []}");
  await wait();
  assert.equal(says(), waiting + "Reload Automations and Scripts");
  assert.equal(texts.length, 1);
});

test("Auto Save waits for a pause and does not make it blink", async (t) => {
  const { open, says, wait, texts } = fixture(t);
  const file = open("automations.yaml");
  for (const text of ["[{alias: H}]", "[{alias: Ha}]", hall]) {
    file.save(text, afterDelay);
    await wait(1_000);
  }
  assert.deepEqual(texts, []);
  await wait(3_000);
  assert.equal(says(), waiting + "Reload Automations");

  file.save("[{alias: Kitchen}]", afterDelay);
  await wait(3_000);
  assert.equal(texts.length, 1);
});

test("a file with an error has no reload, only the error", async (t) => {
  const { open, says, wait } = fixture(t);
  const file = open("automations.yaml");
  file.save("- alias: [\n");
  await wait();
  assert.equal(
    says(),
    "$(error) Saved, but Home Assistant cannot read automations.yaml. It has a YAML error.",
  );
  assert.equal(status.command.command, "vscode.open");
  await commands.ran["spook.reloadSaved"]();

  file.save(hall);
  await wait();
  assert.equal(says(), waiting + "Reload Automations");
});

test("a configuration that cannot be read now is read a moment later", async (t) => {
  const { open, says, wait, unreadable } = fixture(t);
  unreadable(1);
  open("automations.yaml").save(hall);
  await wait();
  assert.equal(says(), undefined);
  await wait(3_000);
  assert.equal(says(), waiting + "Reload Automations");
});

test("a restart and an unknown part each say so", async (t) => {
  const root = "http: {}\nlovelace: {mode: yaml}\n";
  const { open, says, wait, ran } = fixture(t, { [configuration]: root });
  const file = open(configuration);
  file.save(root.replace("yaml", "storage"));
  await wait();
  assert.equal(says(), waiting + "It needs a reload or a restart.");
  await commands.ran["spook.reloadSaved"]();

  // The home has no reload for this integration.
  file.save(root.replace("{}", "{server_port: 80}"));
  await wait();
  assert.equal(says(), waiting + "Restart Home Assistant");
  await commands.ran["spook.reloadSaved"]();
  assert.deepEqual(ran, ["choose", "restart"]);
});

test("a macro has a reload of its own", async (t) => {
  const path = "custom_templates/tools.jinja";
  const { open, wait, ran } = fixture(t, {
    [configuration]: "",
    [path]: "{% macro a() %}{% endmacro %}",
  });
  open(path).save("{% macro b() %}{% endmacro %}");
  await wait();
  await commands.ran["spook.reloadSaved"]();
  assert.deepEqual(ran, [["homeassistant.reload_custom_templates"]]);
});

test("it goes away after the reload, and stays after one that failed", async (t) => {
  const { open, says, wait, saved } = fixture(t);
  const target = { domain: "automation", service: "reload" } as never;
  const file = open("automations.yaml");
  file.save(hall);
  await wait();

  saved.reloading(target)(false);
  await wait();
  assert.equal(says(), waiting + "Reload Automations");

  const done = saved.reloading(target);
  done(true);
  await wait();
  assert.equal(says(), undefined);
  assert.equal(commands.context["spook.reloadWaiting"], false);
});

test("somebody can dismiss it, and the next save starts again", async (t) => {
  const { open, says, wait } = fixture(t);
  open("automations.yaml").save(hall);
  await wait();
  assert.match(status.tooltip.value, /command:spook\.dismissReload/);
  commands.ran["spook.dismissReload"]();
  assert.equal(says(), undefined);

  open("scripts.yaml").save("hall: {sequence: []}");
  await wait();
  assert.equal(says(), waiting + "Reload Scripts");
});

test("a reload from Home Assistant itself counts, one of a single item does not", async (t) => {
  const { open, says, wait, hear, listening } = fixture(t);
  assert.equal(listening(), 0);
  open("automations.yaml").save(hall);
  await wait();
  assert.equal(listening(), 1);

  hear("automation.reload", { id: "1" });
  hear("script.reload");
  hear("light.turn_on");
  await wait();
  assert.equal(says(), waiting + "Reload Automations");

  hear("automation.reload");
  await wait();
  assert.equal(says(), undefined);
  assert.equal(listening(), 0);
});

test("a lost connection keeps the message in place, without a button", async (t) => {
  const { open, says, wait, saved, state, remote, remoteOf } = fixture(t);
  open("automations.yaml").save(hall);
  await wait();

  const away = { home: remote.home, name: "Home", state: "reconnecting" };
  state.remote = undefined;
  saved.changeHome(undefined, away as never);
  const past =
    "$(refresh) Saved. Home Assistant had not read it yet when the connection dropped.";
  assert.equal(says(), past);
  assert.equal(status.command, undefined);

  state.remote = remoteOf().remote;
  saved.changeHome(state.remote, undefined);
  await wait();
  assert.equal(says(), past + " Reload Automations");
  assert.equal(status.command, "spook.reloadSaved");
});

test("a restart reads everything, also when somebody else asked for it", async (t) => {
  const { open, says, wait, saved, state, hear, remote, remoteOf } = fixture(t);
  const away = { home: remote.home, name: "Home", state: "reconnecting" };
  const file = open("automations.yaml");
  file.save(hall);
  await wait();
  saved.restarting(true);
  assert.equal(says(), undefined);

  // Home Assistant can refuse, so only the lost connection says it happens.
  file.save("[{alias: Kitchen}]");
  await wait();
  hear("homeassistant.restart");
  await wait();
  assert.equal(says(), waiting + "Reload Automations");
  state.remote = undefined;
  saved.changeHome(undefined, away as never);
  assert.equal(says(), undefined);

  state.remote = remoteOf().remote;
  saved.changeHome(state.remote, undefined);
  file.save(hall);
  await wait();
  state.remote = { ...state.remote, starting: true };
  saved.changeHome(state.remote, undefined);
  assert.equal(says(), undefined);
});

test("an unanswered restart leaves the message until the home goes away", async (t) => {
  const { open, says, wait, saved, state, remote } = fixture(t);
  open("automations.yaml").save(hall);
  await wait();
  saved.restarting(false);
  assert.equal(says(), waiting + "Reload Automations");

  // Much later, a connection that drops has nothing to do with it.
  await wait(600_000);
  state.remote = undefined;
  saved.changeHome(undefined, {
    home: remote.home,
    name: "Home",
    state: "reconnecting",
  });
  assert.match(says() ?? "", /connection dropped/);
});

test("another home and signing out clear it", async (t) => {
  const { open, says, wait, saved, state, remote, remoteOf } = fixture(t);
  const file = open("automations.yaml");
  file.save(hall);
  await wait();
  state.remote = remoteOf("https://other.example/").remote;
  saved.changeHome(state.remote, undefined);
  assert.equal(says(), undefined);

  state.remote = remote;
  saved.changeHome(remote, undefined);
  file.save("[]");
  await wait();
  assert.ok(says());
  state.remote = undefined;
  saved.changeHome(undefined, undefined);
  assert.equal(says(), undefined);
});

test("typing kept from before is compared with the file on the home", async (t) => {
  const root = "http: {}\nscript: {}\n";
  const { says, wait, saved, state } = fixture(t, { [configuration]: root });
  const after = root.replace("script: {}", "script: {hall: {}}");
  workspace.fs.readFile = async () => new TextEncoder().encode(root);
  const doc = {
    uri: Uri.parse(`${folder.uri}/${configuration}`),
    isDirty: true,
    getText: () => after,
  };
  workspace.textDocuments = [doc];
  saved.changeHome(state.remote, undefined);
  await wait();

  workspace.events.will({ document: doc, reason: manual });
  workspace.events.save(doc);
  await wait();
  assert.equal(says(), waiting + "Reload Scripts");
});
