import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { CodeAction, ExtensionContext, Uri } from "vscode";

import type { Away } from "../../../src/connection/away.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  // A scene beside its room.
  export const commands = {}, languages = {}, window = {}, workspace = {isTrusted: true}, env = {};
  export const CodeActionKind = {QuickFix: "quickfix"};
  export class CodeAction {constructor(title, kind) {this.title = title; this.kind = kind}}
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export class EventEmitter {fire() {} dispose() {}}
  export const Uri = {from: ({scheme,authority,path})=>({scheme,authority,path,toString:()=>scheme+"://"+authority+path})};
`);
const { commands, languages, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerSceneRoom } =
  await import("../../../src/editor/scenes/register.ts");
hooks.deregister();

const home = "https://home.example.test/";
const scene = `name: Evening
entities:
  light.hall:
    state: "on"
    brightness: 90 # half
  light.desk: "on"
  sensor.power: 12
`;
const light = (id: string, state: string, brightness?: number) => ({
  entity_id: id,
  state,
  attributes: { brightness, color_mode: "brightness" },
});

function setup(states: unknown[]) {
  let text = scene;
  const told: string[] = [];
  const state = {
    remote: undefined as Remote | undefined,
    away: undefined as Away | undefined,
    reads: 0,
    edits: 0,
    asked: () => {},
    title: "",
    diff: [] as Uri[],
  };
  const doc = {
    uri: { toString: () => "spook://evening", scheme: "spook" },
    version: 1,
    isClosed: false,
    getText: () => text,
    offsetAt: (offset: number) => offset,
    positionAt: (offset: number) => offset,
  };
  const draft = {
    kind: "scene",
    home,
    ref: { kind: "scene", id: "scene.evening" },
    busy: false,
  } as unknown as Draft;
  state.remote = {
    home,
    address: home,
    client: {
      async request(type: string) {
        assert.equal(type, "get_states");
        state.reads++;
        state.asked();
        return states;
      },
    },
  } as unknown as Remote;
  const say = async (message: string) => void told.push(message);
  Object.assign(window, {
    activeTextEditor: {
      document: doc,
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
    },
    showInformationMessage: say,
    showWarningMessage: say,
    showErrorMessage: say,
  });
  Object.assign(workspace, {
    onDidCloseTextDocument() {},
    registerTextDocumentContentProvider(
      _: string,
      provider: { provideTextDocumentContent(uri: Uri): string },
    ) {
      workspace.read = (uri: Uri) => provider.provideTextDocumentContent(uri);
    },
  });
  const registered = new Map<string, (...args: unknown[]) => Promise<void>>();
  Object.assign(commands, {
    registerCommand: (id: string, run: () => Promise<void>) =>
      void registered.set(id, run),
    async executeCommand(id: string, left: Uri, right: Uri, title: string) {
      if (id !== "vscode.diff") return;
      Object.assign(state, { title, diff: [left, right] });
    },
  });
  languages.registerCodeActionsProvider = (_: unknown, provider: unknown) => {
    languages.provider = provider;
  };
  const { clear } = registerSceneRoom(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      current: () => state.remote,
      away: () => state.away,
      lookup: () => draft,
    },
  );
  return {
    state,
    told,
    doc,
    clear,
    text: () => text,
    sides: () => state.diff.map((uri) => workspace.read(uri)),
    compare: () => registered.get("spook.compareWithRoom")!(),
    fixes: (part: string): CodeAction[] | undefined =>
      languages.provider.provideCodeActions(
        doc,
        { start: scene.indexOf(part) },
        {},
      ),
    fix: ({ command }: CodeAction) =>
      registered.get(command!.command)!(...command!.arguments!),
  };
}

test("the scene and the room show side by side, with the states of now", async () => {
  const host = setup([
    light("light.hall", "on", 200),
    light("light.desk", "on"),
  ]);
  await host.compare();
  assert.match(host.state.title, /^Evening · Scene ↔ Room at /);
  const [before, after] = host.sides();
  assert.match(before, /brightness: 90/);
  assert.match(after, /brightness: 200/);
  assert.match(after, /# sensor\.power: Not compared/);
  assert.deepEqual(host.told, []);

  await host.compare();
  assert.equal(host.state.reads, 2);

  // Signing out or another home takes it away.
  host.clear();
  assert.deepEqual(host.sides(), ["", ""]);
});

test("a room that is like the scene is said, and one without states too", async () => {
  const same = setup([
    light("light.hall", "on", 90),
    light("light.desk", "on"),
  ]);
  await same.compare();
  assert.deepEqual(same.told, ["What Evening says is how the room is now."]);

  const nothing = setup([light("light.hall", "unavailable")]);
  await nothing.compare();
  assert.deepEqual(nothing.told, [
    "Nothing in Evening can be compared with the room now.",
  ]);
  assert.deepEqual(nothing.state.diff, []);
});

test("without a connection nothing old shows as now", async () => {
  const away = setup([]);
  away.state.away = { home, name: "Home" } as Away;
  await away.compare();
  assert.match(away.told[0], /is not connected/);
  assert.equal(away.state.reads, 0);

  const left = setup([light("light.hall", "on", 200)]);
  left.state.asked = () => (left.state.remote = undefined);
  await left.compare();
  assert.deepEqual(left.state.diff, []);
  assert.equal(left.fixes("light.hall"), undefined);
});

test("Update from the Room changes one entity in one edit", async () => {
  const host = setup([
    light("light.hall", "on", 200),
    light("light.desk", "off"),
  ]);
  const [fix] = host.fixes("light.hall")!;
  assert.equal(fix.title, "Update from the Room");
  await host.fix(fix);
  assert.equal(host.state.edits, 1);
  assert.match(host.text(), /brightness: 200 # half/);
  assert.match(host.text(), /light\.desk: "on"/);
  assert.deepEqual(host.told, []);

  // A scene cannot set a sensor.
  assert.equal(host.fixes("sensor.power"), undefined);
  assert.equal(host.fixes("name:"), undefined);
});

test("Update from the Room says why it leaves a light alone", async () => {
  const host = setup([light("light.hall", "unavailable")]);
  await host.fix(host.fixes("light.hall")![0]);
  assert.deepEqual(host.told, ["Left out, unavailable now: light.hall."]);
  assert.equal(host.text(), scene);
});

test("Update from the Room leaves a draft alone that changed in between", async () => {
  const host = setup([light("light.hall", "on", 200)]);
  host.state.asked = () => host.doc.version++;
  await host.fix(host.fixes("light.hall")![0]);
  assert.equal(host.text(), scene);
  assert.match(host.told[0], /changed\. Try again/);
});
