import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../src/connection/session.ts";
import type { DocumentRef } from "../../src/editor/drafts/draft.ts";

// A stand-in for the editor. Every status bar item and message the web
// handoff touches lands in `editor`, so a test sees what the user would.
type StatusItem = {
  text: string;
  tooltip: unknown;
  visible: boolean;
  disposed: boolean;
};

const editor = {
  items: [] as StatusItem[],
  messages: [] as string[],
};

const key = "__webHandoffEditor";
(globalThis as Record<string, unknown>)[key] = editor;

const api =
  "data:text/javascript," +
  encodeURIComponent(`
    const editor = () => globalThis.${key};
    const message = async (text) => { editor().messages.push(String(text)); };
    export const env = { uriScheme: "vscode", appName: "Visual Studio Code" };
    export const window = {
      createStatusBarItem: () => {
        const item = {
          text: "",
          tooltip: undefined,
          command: undefined,
          name: undefined,
          visible: false,
          disposed: false,
          show() { item.visible = true; },
          hide() { item.visible = false; },
          dispose() { item.visible = false; item.disposed = true; },
        };
        editor().items.push(item);
        return item;
      },
      showErrorMessage: message,
      showWarningMessage: message,
      showInformationMessage: message,
    };
    export const StatusBarAlignment = { Left: 1, Right: 2 };
    export const ThemeColor = class { constructor(id) { this.id = id; } };
    export const Disposable = class {
      constructor(callback) { this.callback = callback; }
      dispose() { this.callback?.(); }
    };
  `);

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { registerWebHandoff } = await import("../../src/web/handoff.ts");
hooks.deregister();

const ticket = "0123456789abcdef0123456789abcdef0123456789abcdef";
const session = "0a1b2c3d4e5f";
const storageKey = "storage-key-7f3a9c";
const capabilities = [
  "editor.web_handoff",
  "editor.handoff",
  "automation.open",
];

type Listener = (event: unknown) => void;
type Opened = { remote: Remote; ref: DocumentRef; key: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, resolve, reject };
}

type HomeOptions = {
  respond?: (fields?: Record<string, unknown>) => unknown;
  capabilities?: string[];
  subscribe?: () => Promise<void>;
};

// A connected home. It records each request and subscription, and hands the
// test the listener so it can push events like Home Assistant would.
function home(name: string, options: HomeOptions = {}) {
  const requests: { type: string; fields?: Record<string, unknown> }[] = [];
  const subscriptions: {
    type: string;
    fields: Record<string, unknown>;
    listener: Listener;
  }[] = [];
  const state = { unsubscribed: 0 };
  const respond =
    options.respond ??
    (() => ({
      kind: "automation",
      id: "automation.porch_lights",
      key: storageKey,
    }));

  const remote = {
    name,
    home: "https://" + name.toLowerCase() + ".example/",
    address: "https://" + name.toLowerCase() + ".example/",
    client: {
      homeassistant: "2026.12.1",
      result: {
        reason: null,
        version: "4.0",
        protocol: 1,
        capabilities: options.capabilities ?? capabilities,
      },
      async request(type: string, fields?: Record<string, unknown>) {
        requests.push({ type, fields });

        return respond(fields);
      },
      async subscribe(
        type: string,
        fields: Record<string, unknown>,
        listener: Listener,
      ) {
        subscriptions.push({ type, fields, listener });
        await options.subscribe?.();

        return () => {
          state.unsubscribed++;
        };
      },
      close() {},
    },
  } as unknown as Remote;

  // Pushes an event through every listener the home was handed, the way a
  // late event from an old subscription would still arrive.
  const emit = (event: unknown) => {
    for (const subscription of subscriptions) subscription.listener(event);
  };

  return { remote, requests, subscriptions, state, emit };
}

// Registers the web handoff against a fresh editor. `state.current` is what
// the handoff sees as the connected home, and a test may swap it mid-flight.
function setup(t: TestContext, initial?: Remote) {
  editor.items = [];
  editor.messages = [];

  const subscriptions: { dispose(): void }[] = [];
  const context = {
    subscriptions,
    extension: { id: "frenck.spook" },
  } as unknown as ExtensionContext;
  const state: {
    current: Remote | undefined;
    open: (remote: Remote, ref: DocumentRef, key: string) => Promise<unknown>;
  } = { current: initial, open: async () => undefined };
  const opened: Opened[] = [];
  const templates: string[] = [];
  const logged: string[] = [];

  const originals = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  for (const level of Object.keys(originals) as (keyof typeof originals)[]) {
    console[level] = (...parts: unknown[]) => {
      logged.push(parts.map((part) => describe(part)).join(" "));
    };
  }
  t.after(() => {
    Object.assign(console, originals);
    for (const subscription of subscriptions) subscription.dispose();
  });

  const update = registerWebHandoff(
    context,
    () => state.current,
    async (remote, ref, documentKey) => {
      opened.push({ remote, ref, key: documentKey });

      return state.open(remote, ref, documentKey);
    },
    async (text) => templates.push(text),
  );

  return { context, state, opened, templates, logged, update };
}

function describe(value: unknown): string {
  if (value instanceof Error) return value.message + "\n" + value.stack;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// Waits until whatever the handoff started has settled, including work it
// did not return.
async function settle() {
  for (let round = 0; round < 10; round++) {
    await new Promise((done) => setImmediate(done));
  }
}

function visibleTexts() {
  return editor.items
    .filter((item) => item.visible && !item.disposed)
    .map((item) => item.text + " " + describe(item.tooltip));
}

function showsCode(code: string) {
  return visibleTexts().some((text) => text.includes(code));
}

function assertNothingLeaked(
  output: { logged: string[] },
  ...secrets: string[]
) {
  for (const secret of secrets) {
    for (const message of editor.messages) {
      assert.ok(!message.includes(secret), "message leaks: " + message);
    }
    for (const line of output.logged) {
      assert.ok(!line.includes(secret), "log leaks: " + line);
    }
    for (const text of visibleTexts()) {
      assert.ok(!text.includes(secret), "status bar leaks: " + text);
    }
  }
}

test("returns an update function and does nothing without a home", async (t) => {
  const output = setup(t);

  assert.equal(typeof output.update, "function");
  output.update();
  output.update(undefined);
  await settle();

  assert.deepEqual(visibleTexts(), []);
  assert.deepEqual(output.opened, []);
  assert.deepEqual(editor.messages, []);
});

test("listens for web handoffs on a home that supports them", async (t) => {
  const house = home("House");
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();

  assert.equal(house.subscriptions.length, 1);
  assert.equal(house.subscriptions[0].type, "spook/editor/web_listen");
  assert.deepEqual(house.subscriptions[0].fields, {});
  assert.deepEqual(house.requests, []);
});

test("shows the session code in the status bar", async (t) => {
  const house = home("House");
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  await settle();

  assert.ok(showsCode(session), "the status bar shows " + session);
  assert.deepEqual(house.requests, []);
  assert.deepEqual(output.opened, []);
});

test("a new session code replaces the old one", async (t) => {
  const house = home("House");
  const output = setup(t, house.remote);
  const next = "ffeeddccbbaa";

  output.update(house.remote);
  await settle();
  house.emit({ session });
  await settle();
  house.emit({ session: next });
  await settle();

  assert.ok(showsCode(next));
  assert.ok(!showsCode(session), "the old code is gone");
});

test("redeems a ticket and opens what it names", async (t) => {
  const house = home("House");
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  await settle();
  house.emit({ ticket });
  await settle();

  assert.deepEqual(house.requests, [
    { type: "spook/editor/redeem", fields: { ticket } },
  ]);
  assert.equal(output.opened.length, 1);
  assert.equal(output.opened[0].remote, house.remote);
  assert.deepEqual(output.opened[0].ref, {
    kind: "automation",
    id: "automation.porch_lights",
  });
  assert.equal(output.opened[0].key, storageKey);
  assertNothingLeaked(output, ticket, storageKey);
});

test("opens a script, a scene and a dashboard too", async (t) => {
  const answers = [
    { kind: "script", id: "script.good_night", key: storageKey },
    { kind: "scene", id: "scene.movie_night", key: storageKey },
    { kind: "dashboard", id: "dashboard-energy", key: storageKey },
  ];
  const house = home("House", { respond: () => answers.shift() });
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  for (let round = 0; round < 3; round++) {
    house.emit({ ticket });
    await settle();
  }

  assert.deepEqual(
    output.opened.map((opened) => opened.ref),
    [
      { kind: "script", id: "script.good_night" },
      { kind: "scene", id: "scene.movie_night" },
      { kind: "dashboard", id: "dashboard-energy" },
    ],
  );
});

test("hands a template to the scratchpad, an empty one too", async (t) => {
  const texts = ["{{ states('sun.sun') }}\n", ""];
  const answers = texts.map((template) => ({ kind: "template", template }));
  const house = home("House", { respond: () => answers.shift() });
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  house.emit({ ticket });
  await settle();
  house.emit({ ticket });
  await settle();

  assert.deepEqual(output.templates, texts);
  assert.deepEqual(output.opened, []);
  assert.deepEqual(editor.messages, []);
  assertNothingLeaked(output, ticket, "sun.sun");
});

test("updating with the same home twice subscribes once", async (t) => {
  const house = home("House");
  const output = setup(t, house.remote);

  output.update(house.remote);
  output.update(house.remote);
  await settle();
  output.update(house.remote);
  await settle();

  assert.equal(house.subscriptions.length, 1);
  assert.equal(house.state.unsubscribed, 0);

  house.emit({ session });
  house.emit({ ticket });
  await settle();

  assert.equal(house.requests.length, 1);
  assert.equal(output.opened.length, 1);
});

for (const [label, missing] of [
  ["web handoff", "editor.web_handoff"],
  ["handoff", "editor.handoff"],
] as const) {
  test(`does not listen without the ${label} capability`, async (t) => {
    const house = home("House", {
      capabilities: capabilities.filter((name) => name !== missing),
    });
    const output = setup(t, house.remote);

    output.update(house.remote);
    await settle();

    assert.deepEqual(house.subscriptions, []);
    assert.deepEqual(house.requests, []);
    assert.deepEqual(output.opened, []);
  });
}

test("switching homes unsubscribes the old one and listens on the new", async (t) => {
  const house = home("House");
  const cabin = home("Cabin");
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  output.state.current = cabin.remote;
  output.update(cabin.remote);
  await settle();

  assert.equal(house.state.unsubscribed, 1);
  assert.equal(cabin.subscriptions.length, 1);
  assert.equal(cabin.state.unsubscribed, 0);

  // A late event on the old subscription must not reach the new home.
  house.emit({ ticket });
  house.emit({ session });
  await settle();

  assert.deepEqual(house.requests, []);
  assert.deepEqual(cabin.requests, []);
  assert.deepEqual(output.opened, []);
  assert.ok(!showsCode(session));
});

test("switching homes while subscribing drops the late subscription", async (t) => {
  const pending = deferred<void>();
  const house = home("House", { subscribe: () => pending.promise });
  const cabin = home("Cabin");
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  assert.equal(house.subscriptions.length, 1);

  output.state.current = cabin.remote;
  output.update(cabin.remote);
  await settle();
  pending.resolve();
  await settle();

  assert.equal(house.state.unsubscribed, 1, "the late subscription is closed");
  assert.equal(cabin.subscriptions.length, 1);

  house.emit({ ticket });
  await settle();

  assert.deepEqual(house.requests, []);
  assert.deepEqual(output.opened, []);
});

test("disconnecting while subscribing drops the late subscription", async (t) => {
  const pending = deferred<void>();
  const house = home("House", { subscribe: () => pending.promise });
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  output.state.current = undefined;
  output.update(undefined);
  await settle();
  pending.resolve();
  await settle();

  assert.equal(house.state.unsubscribed, 1);

  house.emit({ session });
  house.emit({ ticket });
  await settle();

  assert.deepEqual(house.requests, []);
  assert.deepEqual(output.opened, []);
  assert.ok(!showsCode(session));
});

test("switching homes while redeeming does not open the item", async (t) => {
  const pending = deferred<unknown>();
  const house = home("House", { respond: () => pending.promise });
  const cabin = home("Cabin");
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  house.emit({ ticket });
  await settle();
  assert.equal(house.requests.length, 1);

  output.state.current = cabin.remote;
  output.update(cabin.remote);
  await settle();
  pending.resolve({
    kind: "automation",
    id: "automation.porch_lights",
    key: storageKey,
  });
  await settle();

  assert.deepEqual(output.opened, []);
  assert.deepEqual(cabin.requests, []);
  assertNothingLeaked(output, ticket, storageKey);
});

test("disconnecting while redeeming does not open the item", async (t) => {
  const pending = deferred<unknown>();
  const house = home("House", { respond: () => pending.promise });
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ ticket });
  await settle();

  output.state.current = undefined;
  output.update(undefined);
  await settle();
  pending.resolve({
    kind: "automation",
    id: "automation.porch_lights",
    key: storageKey,
  });
  await settle();

  assert.deepEqual(output.opened, []);
});

test("disconnecting unsubscribes and clears the session code", async (t) => {
  const house = home("House");
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  await settle();
  assert.ok(showsCode(session));

  output.state.current = undefined;
  output.update(undefined);
  await settle();

  assert.equal(house.state.unsubscribed, 1);
  assert.ok(!showsCode(session), "the code is gone after disconnecting");
});

test("disposing the extension unsubscribes and ignores later events", async (t) => {
  const house = home("House");
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  await settle();
  assert.ok(output.context.subscriptions.length >= 1);

  for (const subscription of output.context.subscriptions) {
    subscription.dispose();
  }
  await settle();

  assert.equal(house.state.unsubscribed, 1);
  assert.ok(!showsCode(session));

  house.emit({ session: "ffeeddccbbaa" });
  house.emit({ ticket });
  await settle();

  assert.deepEqual(house.requests, []);
  assert.deepEqual(output.opened, []);
  assert.deepEqual(visibleTexts(), []);
});

test("disposing while subscribing drops the late subscription", async (t) => {
  const pending = deferred<void>();
  const house = home("House", { subscribe: () => pending.promise });
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  for (const subscription of output.context.subscriptions) {
    subscription.dispose();
  }
  pending.resolve();
  await settle();

  assert.equal(house.state.unsubscribed, 1);
});

test("ignores events without a valid ticket or session", async (t) => {
  const house = home("House");
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();

  const malformed: unknown[] = [
    undefined,
    null,
    "",
    ticket,
    42,
    [],
    [ticket],
    {},
    { ticket: "" },
    { ticket: 12 },
    { ticket: null },
    { ticket: [ticket] },
    { ticket: ticket.toUpperCase() },
    { ticket: ticket.slice(1) },
    { ticket: ticket + "0" },
    { ticket: ticket.slice(1) + "g" },
    { ticket: " " + ticket },
    { ticket: ticket + "\n" },
    { session: "" },
    { session: 12 },
    { session: session.toUpperCase() },
    { session: session.slice(1) },
    { session: session + "0" },
    { session: session.slice(1) + "z" },
    { session: session + " " },
    { session: "<b>0a1b2c</b>" },
  ];
  for (const event of malformed) house.emit(event);
  await settle();

  assert.deepEqual(house.requests, []);
  assert.deepEqual(output.opened, []);
  assert.ok(!showsCode(session.toUpperCase()));
  assert.ok(!showsCode("<b>"));
  assertNothingLeaked(output, ticket);
});

test("does not open a malformed redeem response", async (t) => {
  const responses: unknown[] = [
    undefined,
    null,
    "automation.porch_lights",
    [],
    {},
    { kind: "automation", id: "automation.porch_lights" },
    { kind: "automation", id: "automation.porch_lights", key: "" },
    { kind: "automation", id: "automation.porch_lights", key: 12 },
    { kind: "automation", id: "script.good_night", key: storageKey },
    { kind: "automation", id: "automation.Porch", key: storageKey },
    { kind: "automation", id: 12, key: storageKey },
    { kind: "scene", id: "automation.evening", key: storageKey },
    { kind: "light", id: "light.evening", key: storageKey },
    { kind: "template" },
    { kind: "template", template: 12 },
    { kind: "template", template: "x".repeat(100_001) },
    { template: "{{ 1 }}" },
    { kind: "dashboard", id: "Energy Dashboard", key: storageKey },
    { id: "automation.porch_lights", key: storageKey },
  ];
  let index = 0;
  const house = home("House", { respond: () => responses[index++] });
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  for (let round = 0; round < responses.length; round++) {
    house.emit({ ticket });
    await settle();
  }

  assert.equal(house.requests.length, responses.length);
  assert.deepEqual(output.opened, []);
  assert.deepEqual(output.templates, []);
  assertNothingLeaked(output, ticket, storageKey);
});

test("a failing redeem does not open anything", async (t) => {
  const house = home("House", {
    respond: () => {
      throw new Error("ticket " + ticket + " expired");
    },
  });
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  house.emit({ ticket });
  await settle();

  assert.equal(house.requests.length, 1);
  assert.deepEqual(output.opened, []);
  assertNothingLeaked(output, ticket);
});

test("a failing subscription leaves the handoff quiet", async (t) => {
  const house = home("House", {
    subscribe: async () => {
      throw new Error("unknown_command");
    },
  });
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();

  assert.equal(house.subscriptions.length, 1);
  assert.deepEqual(house.requests, []);
  assert.deepEqual(output.opened, []);
  assert.deepEqual(visibleTexts(), []);
});

test("a failing open does not escape as an unhandled rejection", async (t) => {
  const house = home("House");
  const output = setup(t, house.remote);
  output.state.open = async () => {
    throw new Error("could not open " + storageKey);
  };

  output.update(house.remote);
  await settle();
  house.emit({ session });
  house.emit({ ticket });
  await settle();

  assert.equal(output.opened.length, 1);
  assertNothingLeaked(output, ticket, storageKey);
});

test("keeps listening after a failure", async (t) => {
  let fail = true;
  const house = home("House", {
    respond: () => {
      if (fail) throw new Error("expired");

      return {
        kind: "automation",
        id: "automation.porch_lights",
        key: storageKey,
      };
    },
  });
  const output = setup(t, house.remote);

  output.update(house.remote);
  await settle();
  house.emit({ session });
  house.emit({ ticket });
  await settle();
  fail = false;
  house.emit({ ticket });
  await settle();

  assert.equal(house.requests.length, 2);
  assert.equal(output.opened.length, 1);
});
