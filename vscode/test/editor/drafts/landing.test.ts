import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext, TextDocument } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import type { DocumentKind, Draft } from "../../../src/editor/drafts/draft.ts";
import type { Landed } from "../../../src/editor/drafts/landing.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const StatusBarAlignment={Left:1};
  export const status={show(){this.visible=true},hide(){this.visible=false}};
  export const window={
    createStatusBarItem:(id)=>Object.assign(status,{id}),
    onDidChangeActiveTextEditor(fn){this.activate=fn},
  };
`);
const { window, status } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { saveLanding } = await import("../../../src/editor/drafts/landing.ts");
hooks.deregister();

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const subscriptions: {
    ids: string[];
    listener: (event: unknown) => void;
    stopped: boolean;
  }[] = [];
  const remote = {
    home: "https://home.example/",
    address: "https://home.example/",
    name: "My Home",
    client: {
      async subscribe(
        type: string,
        fields: { entity_ids: string[] },
        listener: (event: unknown) => void,
      ) {
        assert.equal(type, "subscribe_entities");
        const entry = { ids: fields.entity_ids, listener, stopped: false };
        subscriptions.push(entry);
        return () => {
          entry.stopped = true;
        };
      },
    },
  } as unknown as Remote;
  let current: Remote | undefined = remote;
  const draft = { hasPrevious: false };
  const doc = { uri: {}, isClosed: false } as unknown as TextDocument;
  window.activeTextEditor = { document: doc };
  t.after(() => {
    window.activeTextEditor = undefined;
  });
  // Whether it said that the automation is off, each time that it changed.
  const told: boolean[] = [];
  const landing = saveLanding(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    () => draft as Draft,
    () => told.push(landing.saysOff(doc)),
  );
  function save(kind: DocumentKind, extra: Partial<Landed> = {}) {
    landing.show({
      doc,
      remote,
      ref: {
        kind,
        id: kind === "dashboard" ? "wall-panel" : kind + ".hallway",
      },
      submitted: "alias: Hallway lighting\nname: Hallway lighting\n",
      loaded: true,
      newer: false,
      ...extra,
    });
  }
  function connect(next?: Remote) {
    current = next;
    landing.refresh();
  }
  return { save, connect, remote, draft, doc, subscriptions, told };
}

const says = (state: string) => ({ a: { "automation.hallway": { s: state } } });
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("a saved automation is on or off once the home says so", async (t) => {
  const { save, subscriptions, told } = fixture(t);
  save("automation");
  assert.equal(status.visible, true);
  assert.equal(status.text, "$(check) Saved Hallway lighting to My Home.");
  await settle();

  const [follow] = subscriptions;
  assert.deepEqual(follow.ids, ["automation.hallway"]);
  follow.listener(says("on"));
  assert.equal(
    status.text,
    "$(check) Saved Hallway lighting to My Home. It is on.",
  );
  follow.listener({ c: { "automation.hallway": { "+": { s: "off" } } } });
  assert.match(status.text, /It is off\.$/);
  assert.equal(told.at(-1), true);
  assert.match(status.accessibilityInformation.label, /My Home.*is off/);
  follow.listener(says("unavailable"));
  assert.match(status.text, /My Home\.$/);

  t.mock.timers.tick(9_999);
  assert.equal(status.visible, true);
  assert.equal(told.at(-1), false);
  follow.listener(says("off"));
  t.mock.timers.tick(1);
  assert.equal(status.visible, false);
  assert.equal(follow.stopped, true);
  assert.deepEqual(told.slice(-2), [true, false]);
});

test("a lost connection takes the state away, but not the save", async (t) => {
  const { save, connect, remote, subscriptions } = fixture(t);
  save("automation");
  await settle();
  subscriptions[0].listener(says("on"));
  connect({ ...remote });
  assert.equal(status.visible, true);
  assert.equal(status.text, "$(check) Saved Hallway lighting to My Home.");
});

test("a late answer about an earlier save says nothing about the next", async (t) => {
  const { save, subscriptions } = fixture(t);
  save("automation");
  save("script");
  await settle();
  const [follow] = subscriptions;
  assert.equal(follow.stopped, true);
  follow.listener(says("off"));
  assert.equal(
    status.text,
    "$(check) Saved Hallway lighting to My Home. It is ready to run.",
  );
});

test("other kinds say what is true for them, without asking for a state", async (t) => {
  const { save, subscriptions } = fixture(t);
  save("scene");
  assert.match(status.text, /Hallway lighting.*It was not activated\.$/);
  save("dashboard", { submitted: "views: []\n" });
  assert.equal(
    status.text,
    "$(check) Saved wall-panel to My Home. It is ready to view.",
  );
  save("automation", { newer: true });
  assert.match(status.text, /Newer edits are not saved yet\.$/);
  save("automation", { loaded: false });
  assert.match(
    status.text,
    /^\$\(warning\) .*did not confirm that it loaded\.$/,
  );
  await settle();
  assert.deepEqual(subscriptions, []);
});

test("undo is offered only for the saved document in front", (t) => {
  const { save, draft, doc } = fixture(t);
  save("script");
  assert.equal(status.command, undefined);
  draft.hasPrevious = true;
  save("script");
  assert.equal(status.command.command, "spook.restorePrevious");
  assert.deepEqual(status.command.arguments, [doc.uri]);
  assert.match(status.tooltip, /go back to it/);
  assert.doesNotMatch(status.text, /go back/);

  window.activeTextEditor = undefined;
  window.activate();
  assert.equal(status.command, undefined);
  assert.doesNotMatch(status.tooltip, /go back to it/);
});

test("a new dashboard can be opened right away, and a later save says less", (t) => {
  const { save, connect, doc } = fixture(t);
  save("dashboard", { submitted: "views: []\n", first: true });
  assert.equal(
    status.text,
    "$(check) Saved wall-panel to My Home. It is ready to view. $(link-external) Open in Home Assistant",
  );
  assert.equal(status.command.command, "spook.openDashboardExternal");
  assert.deepEqual(status.command.arguments, [doc.uri]);
  assert.match(
    status.accessibilityInformation.label,
    /Select to open it in Home Assistant\.$/,
  );

  // It opens the dashboard of the editor in front, in the home that is there.
  window.activeTextEditor = undefined;
  window.activate();
  assert.equal(status.command, undefined);
  assert.doesNotMatch(status.text, /Open in/);
  window.activeTextEditor = { document: doc };
  connect(undefined);
  assert.equal(status.command, undefined);

  connect();
  save("dashboard", { submitted: "views: []\n" });
  assert.equal(status.command, undefined);
  save("script", { first: true });
  assert.equal(status.command, undefined);
});

test("long names leave room for the outcome", (t) => {
  const { save } = fixture(t);
  save("script", { submitted: `alias: ${"Hallway ".repeat(12)}\n` });
  assert.match(status.text, /… to My Home\. It is ready to run\.$/);
  assert.ok(status.text.length < 100);
});

test("a save that Spook looked up says so, next to what it does not know", (t) => {
  const { save, subscriptions } = fixture(t);
  save("automation", { checked: "reconnected", loaded: false });
  assert.equal(
    status.text,
    "$(warning) Saved Hallway lighting to My Home. Spook checked it after the connection came back. Home Assistant did not confirm that it loaded.",
  );
  assert.deepEqual(subscriptions, []);
  save("dashboard", { checked: "connected" });
  assert.match(
    status.text,
    /checked it in Home Assistant\. It is ready to view/,
  );
});
