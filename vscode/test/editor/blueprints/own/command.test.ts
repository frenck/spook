import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, Uri } from "vscode";

import type { Away } from "../../../../src/connection/away.ts";
import type { Remote } from "../../../../src/connection/session.ts";
import type { Draft } from "../../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  // Making a blueprint one's own.
  export const commands = {}, window = {}, workspace = {isTrusted: true}, env = {};
  export const ViewColumn = {Beside: -2};
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export class EventEmitter {fire() {} dispose() {}}
  export class TabInputTextDiff {constructor(original, modified){this.original=original;this.modified=modified}}
  export const Uri = {from: ({scheme,authority,path})=>({scheme,authority,path,toString:()=>scheme+"://"+authority+path})};
`);
const { commands, window, workspace, TabInputTextDiff } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerOwnBlueprint } =
  await import("../../../../src/editor/blueprints/own/command.ts");
hooks.deregister();

const home = "https://home.example.test/";
const before = `alias: Hall
use_blueprint:
  path: hall.yaml # from the forum
  input: {days: [mon]}
`;
const config = { alias: "Hall", actions: [], mode: "restart" };

type Answer = Record<string, unknown> | Error;

function setup(answer: Answer = { config, not_kept: [] }) {
  let text = before;
  const requests: { type: string; fields: unknown }[] = [];
  const told: string[] = [];
  const state = {
    choose: "Apply" as string | undefined,
    remote: undefined as Remote | undefined,
    away: undefined as Away | undefined,
    visit: 0,
    edits: 0,
    asked: () => {},
    diff: [] as string[],
  };
  const pages = new Map<string, string>();
  const doc = {
    uri: { toString: () => "spook://hall", scheme: "spook" },
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: (offset: number) => offset,
  };
  const draft = {
    kind: "automation",
    home,
    ref: { kind: "automation", id: "automation.hall" },
    revision: "r1",
    busy: false,
  } as unknown as Draft;
  const editor = {
    document: doc,
    viewColumn: 1,
    async edit(
      change: (edit: {
        replace(range: { start: number; end: number }, value: string): void;
      }) => void,
    ) {
      state.edits++;
      change({
        replace({ start, end }, value) {
          text = text.slice(0, start) + value + text.slice(end);
          doc.version++;
        },
      });
      return true;
    },
  };
  state.remote = {
    home,
    address: home,
    name: "Home",
    client: {
      result: { capabilities: ["editor.fill_in_blueprint"] },
      async request(type: string, fields: unknown) {
        requests.push({ type, fields });
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  } as unknown as Remote;

  type Tab = { input: unknown };
  const tabs: Tab[] = [];
  const group: { activeTab?: Tab } = {};
  Object.assign(window, {
    activeTextEditor: editor,
    onDidChangeActiveTextEditor() {},
    tabGroups: {
      all: [{ tabs }],
      activeTabGroup: group,
      close: async () => tabs.splice(0),
    },
    async showInformationMessage(
      message: string,
      ...choices: { title: string }[]
    ) {
      told.push(message);
      state.asked();
      return choices.find(({ title }) => title === state.choose);
    },
    showErrorMessage: async (message: string) => void told.push(message),
    showWarningMessage: async (message: string) => void told.push(message),
    setStatusBarMessage: (message: string) => void told.push(message),
    async showTextDocument() {
      window.activeTextEditor = editor;
    },
  });
  Object.assign(workspace, {
    onDidChangeTextDocument() {},
    onDidCloseTextDocument() {},
    registerTextDocumentContentProvider(
      _: string,
      provider: { provideTextDocumentContent(uri: Uri): string },
    ) {
      workspace.read = (uri: Uri) => provider.provideTextDocumentContent(uri);
    },
  });
  const registered = new Map<string, () => Promise<void>>();
  const contexts = new Map<string, unknown>();
  Object.assign(commands, {
    registerCommand: (id: string, run: () => Promise<void>) =>
      void registered.set(id, run),
    async executeCommand(id: string, ...args: unknown[]) {
      if (id === "setContext") contexts.set(String(args[0]), args[1]);
      if (id !== "vscode.diff") return;
      const [left, right] = args as Uri[];
      state.diff = [workspace.read(left), workspace.read(right)];
      pages.set("title", String(args[2]));
      tabs.push({ input: new TabInputTextDiff(left, right) });
      group.activeTab = tabs.at(-1);
    },
  });
  const { tell } = registerOwnBlueprint(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      current: () => state.remote,
      away: () => state.away,
      lookup: () => draft,
      sameVisit() {
        const from = state.visit;
        return () => state.visit === from;
      },
    },
  );
  return {
    state,
    told,
    requests,
    draft,
    doc,
    contexts,
    tell,
    text: () => text,
    run: () => registered.get("spook.makeThisMyOwn")!(),
  };
}

test("the difference and what goes come first, and Apply is one edit of the draft", async () => {
  const host = setup({ config, not_kept: ["variables.days.0"] });
  await host.run();
  assert.deepEqual(host.requests, [
    {
      type: "spook/editor/fill_in_blueprint",
      fields: {
        kind: "automation",
        config: {
          alias: "Hall",
          use_blueprint: { path: "hall.yaml", input: { days: ["mon"] } },
        },
      },
    },
  ]);
  assert.equal(host.state.diff[0], before);
  assert.equal(host.state.diff[1], host.text());
  assert.equal(host.text(), "alias: Hall\nactions: []\nmode: restart\n");
  assert.equal(host.state.edits, 1);

  const [question] = host.told;
  assert.match(question, /an update of the blueprint does not reach it/);
  assert.match(question, /do not come along: # from the forum\./);
  assert.match(question, /only save this as text.*variables\.days\.0/);
  assert.match(question, /Your home gets it when you save\.$/);
});

test("nothing changes when somebody says no, or when the draft moved on", async () => {
  const no = setup();
  no.state.choose = "Cancel";
  await no.run();
  assert.equal(no.text(), before);

  const typed = setup();
  typed.state.asked = () => typed.doc.version++;
  await typed.run();
  assert.equal(typed.text(), before);
  assert.match(typed.told.at(-1)!, /changed\. Try again/);

  const left = setup();
  left.state.asked = () => left.state.visit++;
  await left.run();
  assert.equal(left.text(), before);
});

test("a blueprint that is not on the home any more is said, and nothing opens", async () => {
  const host = setup({ problem: "Unable to find hall.yaml" });
  await host.run();
  assert.deepEqual(host.told, [
    "Home Assistant cannot fill in this blueprint: Unable to find hall.yaml",
  ]);
  assert.deepEqual(host.state.diff, []);
  assert.equal(host.text(), before);
});

test("an older Spook and another home are never asked", async () => {
  const old = setup();
  old.state.remote!.client.result.capabilities = [];
  await old.run();
  assert.match(old.told[0], /needs a newer Spook/);

  const other = setup();
  Object.assign(other.state.remote!, { home: "https://other.example.test/" });
  await other.run();
  assert.match(other.told[0], /Connect to the home that owns this draft/);

  const away = setup();
  away.state.away = { home, name: "Home" } as Away;
  await away.run();
  assert.match(away.told[0], /is not connected/);
  for (const host of [old, other, away]) assert.deepEqual(host.requests, []);
});

test("the menu only knows it for a draft that uses a blueprint", () => {
  const host = setup();
  host.tell();
  assert.equal(host.contexts.get("spook.usesBlueprint"), true);
  Object.assign(host.doc, { getText: () => "alias: Hall\nactions: []\n" });
  host.tell();
  assert.equal(host.contexts.get("spook.usesBlueprint"), false);
});
