import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext } from "vscode";
import type {
  HandoffConnection,
  SavedPlace,
} from "../../../src/connection/handoff.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { DocumentRef } from "../../../src/editor/drafts/draft.ts";

// A stand-in for the editor. Every call the receiver makes to "vscode" lands
// in `editor`, so a test sees each prompt, message and handler it touched.
type Handler = { handleUri(uri: unknown): unknown };

const editor = {
  handler: undefined as Handler | undefined,
  registrations: 0,
  messages: [] as string[],
  prompts: [] as string[],
};

const key = "__handoffReceiverEditor";
(globalThis as Record<string, unknown>)[key] = editor;

const api =
  "data:text/javascript," +
  encodeURIComponent(`
    const editor = () => globalThis.${key};
    const message = async (text) => { editor().messages.push(String(text)); };
    const prompt = (name) => async () => { editor().prompts.push(name); };
    export const env = { uriScheme: "vscode", appName: "Visual Studio Code" };
    export const window = {
      registerUriHandler: (handler) => {
        editor().handler = handler;
        editor().registrations++;
        return { dispose() { editor().handler = undefined; } };
      },
      showErrorMessage: message,
      showWarningMessage: message,
      showInformationMessage: message,
      showQuickPick: prompt("showQuickPick"),
      showInputBox: prompt("showInputBox"),
      withProgress: async (_options, task) =>
        task({ report() {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }),
    };
    export const ProgressLocation = { Notification: 15, Window: 10 };
    export const Uri = {
      parse: (value) => { const url = new URL(value); return { scheme: url.protocol.slice(0, -1), authority: url.host, path: url.pathname, query: url.search.slice(1), fragment: url.hash.slice(1), toString: () => value }; },
    };
  `);

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { registerHandoff } =
  await import("../../../src/desktop/handoff/receiver.ts");
hooks.deregister();

const ticket = "0123456789abcdef0123456789abcdef0123456789abcdef";
const storageKey = "storage-key-7f3a9c";
const capability = "editor.handoff";

type Opened = {
  remote: Remote;
  ref: DocumentRef;
  key: string;
  place?: SavedPlace;
};

type UriParts = {
  scheme?: string;
  authority?: string;
  path?: string;
  query?: string;
  fragment?: string;
};

// What the editor hands a URI handler: the parts already split, like
// vscode.Uri does, plus the string form.
function uri({
  scheme = "vscode",
  authority = "frenck.spook",
  path = "/open",
  query = "ticket=" + ticket,
  fragment = "",
}: UriParts = {}) {
  const text =
    scheme +
    "://" +
    authority +
    path +
    (query ? "?" + query : "") +
    (fragment ? "#" + fragment : "");

  return {
    scheme,
    authority,
    path,
    query,
    fragment,
    fsPath: path,
    toString: () => text,
    toJSON: () => text,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, resolve, reject };
}

function remote(
  name: string,
  respond: (fields?: Record<string, unknown>) => unknown,
  capabilities = [capability, "automation.open", "script.open"],
) {
  const requests: { type: string; fields?: Record<string, unknown> }[] = [];
  const home = {
    name,
    home: "https://" + name.toLowerCase() + ".example/",
    address: "https://" + name.toLowerCase() + ".example/",
    client: {
      homeassistant: "2026.12.1",
      result: { reason: null, version: "4.0", protocol: 1, capabilities },
      async request(type: string, fields?: Record<string, unknown>) {
        requests.push({ type, fields });

        return respond(fields);
      },
      async subscribe() {
        return () => {};
      },
      close() {},
    },
  } as unknown as Remote;

  return { home, requests };
}

// Registers the receiver against a fresh editor. `state.current` is what the
// receiver sees as the connected home, and a test may swap it mid-flight.
function setup(
  t: TestContext,
  initial?: Remote,
  connection: HandoffConnection = {
    connect: () => assert.fail("already connected"),
  },
) {
  editor.handler = undefined;
  editor.registrations = 0;
  editor.messages = [];
  editor.prompts = [];

  const subscriptions: { dispose(): void }[] = [];
  const context = {
    subscriptions,
    extension: { id: "frenck.spook" },
  } as unknown as ExtensionContext;
  const state = { current: initial };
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

  registerHandoff(
    context,
    () => state.current,
    async (home, ref, key, place) => {
      opened.push({ remote: home, ref, key, ...(place && { place }) });
    },
    async (text) => templates.push(text),
    connection,
  );

  return { context, state, opened, templates, logged };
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

// Hands the URI to the receiver the way the editor does and waits until
// whatever it started has settled, including work it did not return.
async function deliver(value: unknown) {
  assert.ok(editor.handler, "the receiver registers a URI handler");
  await editor.handler.handleUri(value);
  await settle();
}

async function settle() {
  for (let round = 0; round < 10; round++) {
    await new Promise((done) => setImmediate(done));
  }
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
  }
}

function assertNoPrompt() {
  assert.deepEqual(editor.prompts, []);
}

test("registers one URI handler and keeps it in the subscriptions", (t) => {
  const { context } = setup(t);

  assert.equal(editor.registrations, 1);
  assert.ok(editor.handler);
  assert.ok(context.subscriptions.length >= 1);

  for (const subscription of context.subscriptions) subscription.dispose();
  assert.equal(editor.handler, undefined);
});

test("opens an automation without asking first", async (t) => {
  const house = remote("House", () => ({
    kind: "automation",
    id: "automation.porch_lights",
    key: storageKey,
  }));
  const output = setup(t, house.home);

  await deliver(uri());

  assert.deepEqual(house.requests, [
    { type: "spook/editor/redeem", fields: { ticket } },
  ]);
  assert.equal(output.opened.length, 1);
  assert.equal(output.opened[0].remote, house.home);
  assert.deepEqual(output.opened[0].ref, {
    kind: "automation",
    id: "automation.porch_lights",
  });
  assert.equal(output.opened[0].key, storageKey);
  assertNoPrompt();
  assertNothingLeaked(output, ticket, storageKey);
});

test("opens a script without asking first", async (t) => {
  const house = remote("House", () => ({
    kind: "script",
    id: "script.good_night",
    key: storageKey,
  }));
  const output = setup(t, house.home);

  await deliver(uri());

  assert.deepEqual(house.requests, [
    { type: "spook/editor/redeem", fields: { ticket } },
  ]);
  assert.deepEqual(output.opened, [
    {
      remote: house.home,
      ref: { kind: "script", id: "script.good_night" },
      key: storageKey,
    },
  ]);
  assertNoPrompt();
  assertNothingLeaked(output, ticket, storageKey);
});

test("opens a dashboard without asking first", async (t) => {
  const house = remote("House", () => ({
    kind: "dashboard",
    id: "dashboard-energy",
    key: storageKey,
  }));
  const output = setup(t, house.home);

  await deliver(uri());

  assert.deepEqual(house.requests, [
    { type: "spook/editor/redeem", fields: { ticket } },
  ]);
  assert.deepEqual(output.opened, [
    {
      remote: house.home,
      ref: { kind: "dashboard", id: "dashboard-energy" },
      key: storageKey,
    },
  ]);
  assertNoPrompt();
  assertNothingLeaked(output, ticket, storageKey);
});

test("opens a scene without asking first", async (t) => {
  const house = remote("House", () => ({
    kind: "scene",
    id: "scene.movie_night",
    key: storageKey,
  }));
  const output = setup(t, house.home);

  await deliver(uri());

  assert.deepEqual(output.opened, [
    {
      remote: house.home,
      ref: { kind: "scene", id: "scene.movie_night" },
      key: storageKey,
    },
  ]);
  assertNoPrompt();
  assertNothingLeaked(output, ticket, storageKey);
});

test("hands a template to the scratchpad", async (t) => {
  const template = "{{ states('sun.sun') }}";
  const house = remote("House", () => ({ kind: "template", template }));
  const output = setup(t, house.home);

  await deliver(uri());

  assert.deepEqual(output.templates, [template]);
  assert.deepEqual(output.opened, []);
  assertNoPrompt();
  assertNothingLeaked(output, ticket, template);
});

const porch = {
  kind: "automation",
  id: "automation.porch_lights",
  key: storageKey,
};

test("opens at the place Home Assistant gives", async (t) => {
  const place = { path: ["triggers", 0, "entity_id"], text: "light.porch" };
  const house = remote("House", () => ({ ...porch, place }));
  const output = setup(t, house.home);

  await deliver(uri());

  assert.deepEqual(output.opened[0].place, place);
});

test("a place that makes no sense still opens the item", async (t) => {
  const path = ["triggers"];
  const text = "light.porch";
  for (const place of [
    "triggers",
    { path },
    { text },
    { path, text: "" },
    { path, text: "x".repeat(256) },
    { path: "triggers", text },
    { path: ["triggers", -1], text },
    { path: ["triggers", 0.5], text },
    { path: ["triggers", null], text },
    { path: Array(65).fill("triggers"), text },
  ]) {
    const house = remote("House", () => ({ ...porch, place }));
    const output = setup(t, house.home);

    await deliver(uri());

    assert.equal(output.opened.length, 1);
    assert.ok(!output.opened[0].place);
  }
});

test("each valid handoff redeems its own ticket once", async (t) => {
  const second = "fedcba9876543210fedcba9876543210fedcba9876543210";
  const house = remote("House", (fields) => ({
    kind: "automation",
    id: fields?.ticket === ticket ? "automation.first" : "automation.second",
    key: storageKey,
  }));
  const output = setup(t, house.home);

  await deliver(uri());
  await deliver(uri({ query: "ticket=" + second }));

  assert.deepEqual(
    house.requests.map((request) => request.fields),
    [{ ticket }, { ticket: second }],
  );
  assert.deepEqual(
    output.opened.map((opened) => opened.ref.id),
    ["automation.first", "automation.second"],
  );
});

const invalid: [string, UriParts][] = [
  ["a fragment", { fragment: "x" }],
  ["a fragment that repeats the ticket", { fragment: "ticket=" + ticket }],
  ["another extension as authority", { authority: "someone.else" }],
  ["an authority with a port", { authority: "frenck.spook:80" }],
  ["an authority with user info", { authority: "user@frenck.spook" }],
  ["an empty authority", { authority: "" }],
  ["another scheme", { scheme: "vscode-insiders" }],
  ["the web scheme", { scheme: "https" }],
  ["another path", { path: "/callback" }],
  ["a trailing slash", { path: "/open/" }],
  ["a nested path", { path: "/open/automation" }],
  ["an empty path", { path: "" }],
  ["a path with different case", { path: "/Open" }],
  ["an encoded path", { path: "/%6Fpen" }],
  ["an extra parameter", { query: "ticket=" + ticket + "&kind=script" }],
  ["an extra parameter first", { query: "kind=script&ticket=" + ticket }],
  ["an empty extra parameter", { query: "ticket=" + ticket + "&" }],
  ["a duplicate ticket", { query: "ticket=" + ticket + "&ticket=" + ticket }],
  [
    "two different tickets",
    {
      query:
        "ticket=" +
        ticket +
        "&ticket=fedcba9876543210fedcba9876543210fedcba9876543210",
    },
  ],
  ["no query", { query: "" }],
  ["no ticket value", { query: "ticket=" }],
  ["a bare ticket name", { query: "ticket" }],
  ["a ticket name with different case", { query: "Ticket=" + ticket }],
  ["a short ticket", { query: "ticket=" + ticket.slice(1) }],
  ["a long ticket", { query: "ticket=" + ticket + "0" }],
  ["an uppercase ticket", { query: "ticket=" + ticket.toUpperCase() }],
  ["one uppercase letter", { query: "ticket=" + ticket.slice(0, -1) + "F" }],
  ["a ticket with non-hex", { query: "ticket=" + ticket.slice(0, -1) + "g" }],
  ["a percent-encoded ticket", { query: "ticket=%30" + ticket.slice(1) }],
  ["a ticket with a space", { query: "ticket=" + ticket.slice(0, -1) + "+" }],
  ["a padded ticket", { query: "ticket=%20" + ticket }],
  ["a ticket with a newline", { query: "ticket=" + ticket + "%0A" }],
  ["a base64url ticket", { query: "ticket=" + "A-_".repeat(16) }],
];

for (const [name, parts] of invalid) {
  test(
    "rejects a URI with " + name + " before talking to the home",
    async (t) => {
      const house = remote("House", () => ({
        kind: "automation",
        id: "automation.porch_lights",
        key: storageKey,
      }));
      const output = setup(t, house.home);

      await deliver(uri(parts));

      assert.deepEqual(house.requests, []);
      assert.deepEqual(output.opened, []);
      assertNoPrompt();
      assertNothingLeaked(output, ticket);
    },
  );
}

test("rejects a URI given as a bare string or an empty object", async (t) => {
  const house = remote("House", () => ({}));
  const output = setup(t, house.home);

  for (const value of ["vscode://frenck.spook/open?ticket=" + ticket, {}]) {
    await deliver(value);
  }

  assert.deepEqual(house.requests, []);
  assert.deepEqual(output.opened, []);
  assertNoPrompt();
});

test("connects first, then opens that one item once", async (t) => {
  const house = remote("House", () => porch);
  let asked = 0;
  const output = setup(t, undefined, {
    async connect() {
      asked++;
      output.state.current = house.home;
      return house.home;
    },
  });

  await deliver(uri());

  assert.equal(asked, 1);
  assert.deepEqual(house.requests, [
    { type: "spook/editor/redeem", fields: { ticket } },
  ]);
  assert.deepEqual(output.opened, [
    {
      remote: house.home,
      ref: { kind: "automation", id: "automation.porch_lights" },
      key: storageKey,
    },
  ]);
  assert.deepEqual(editor.messages, []);
  assertNothingLeaked(output, ticket, storageKey);
});

test("waits for the home that VS Code connects to by itself", async (t) => {
  const house = remote("House", () => porch);
  const returning = deferred<void>();
  const output = setup(t, undefined, {
    startup: () => returning.promise,
    connect: () => assert.fail("nobody has to choose a home"),
  });

  const delivered = deliver(uri());
  await settle();
  assert.deepEqual(house.requests, []);

  output.state.current = house.home;
  returning.resolve();
  await delivered;

  assert.equal(house.requests.length, 1);
  assert.equal(output.opened.length, 1);
});

test("a cancelled sign-in opens nothing and says so", async (t) => {
  const output = setup(t, undefined, { connect: async () => undefined });

  await deliver(uri());

  assert.deepEqual(output.opened, []);
  assert.equal(editor.messages.length, 1);
  assert.match(editor.messages[0], /not connected.*nothing opened/);
  assertNothingLeaked(output, ticket);
});

test("a home that stays away longer than the link lasts brings up no question", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const returning = deferred<void>();
  const output = setup(t, undefined, {
    startup: () => returning.promise,
    connect: () => assert.fail("asked after the link ran out"),
  });

  const delivered = deliver(uri());
  t.mock.timers.tick(60_000);
  returning.resolve();
  await delivered;

  assert.deepEqual(output.opened, []);
  assert.equal(editor.messages.length, 1);
  assertNothingLeaked(output, ticket);
});

test("signing in to another home opens nothing there and says so", async (t) => {
  // A home does not know the ticket of another one.
  const cabin = remote("Cabin", () => null);
  const output = setup(t, undefined, {
    async connect() {
      output.state.current = cabin.home;
      return cabin.home;
    },
  });

  await deliver(uri());

  assert.equal(cabin.requests.length, 1);
  assert.deepEqual(output.opened, []);
  assert.equal(editor.messages.length, 1);
  assert.match(editor.messages[0], /another home/);
  assertNothingLeaked(output, ticket);
});

test("an invalid URI never asks to connect", async (t) => {
  setup(t, undefined, {
    startup: () => assert.fail("waited for a home"),
    connect: () => assert.fail("asked for a home"),
  });

  for (const [, parts] of invalid) await deliver(uri(parts));

  assert.deepEqual(editor.messages, []);
});

test("does not redeem when the home lacks the handoff capability", async (t) => {
  const house = remote(
    "House",
    () => ({
      kind: "automation",
      id: "automation.porch_lights",
      key: storageKey,
    }),
    ["automation.open", "script.open", "editor.files"],
  );
  const output = setup(t, house.home);

  await deliver(uri());

  assert.deepEqual(house.requests, []);
  assert.deepEqual(output.opened, []);
  assertNoPrompt();
  assertNothingLeaked(output, ticket);
});

test("does not mistake a similar capability for the handoff one", async (t) => {
  const house = remote(
    "House",
    () => ({
      kind: "automation",
      id: "automation.porch_lights",
      key: storageKey,
    }),
    ["editor.handoff_v2", "editor", "handoff", "Editor.Handoff"],
  );
  const output = setup(t, house.home);

  await deliver(uri());

  assert.deepEqual(house.requests, []);
  assert.deepEqual(output.opened, []);
});

const malformed: [string, unknown][] = [
  ["nothing", undefined],
  ["null", null],
  ["a string", "automation.porch_lights"],
  ["an array", [{ kind: "automation", id: "automation.x", key: storageKey }]],
  ["an empty object", {}],
  ["an unknown kind", { kind: "light", id: "light.x", key: storageKey }],
  ["a template without a text", { kind: "template" }],
  ["a blueprint kind", { kind: "blueprint", id: "x.yaml", key: storageKey }],
  [
    "a kind with different case",
    { kind: "Automation", id: "automation.x", key: storageKey },
  ],
  ["no kind", { id: "automation.x", key: storageKey }],
  ["no id", { kind: "automation", key: storageKey }],
  ["an empty id", { kind: "automation", id: "", key: storageKey }],
  ["a numeric id", { kind: "automation", id: 7, key: storageKey }],
  [
    "an object id",
    { kind: "automation", id: { id: "automation.x" }, key: storageKey },
  ],
  ["no key", { kind: "automation", id: "automation.x" }],
  ["an empty key", { kind: "automation", id: "automation.x", key: "" }],
  ["a numeric key", { kind: "automation", id: "automation.x", key: 42 }],
  ["a null key", { kind: "automation", id: "automation.x", key: null }],
  [
    "an automation id for a script",
    { kind: "script", id: "automation.x", key: storageKey },
  ],
  [
    "a script id for an automation",
    { kind: "automation", id: "script.x", key: storageKey },
  ],
];

for (const [name, response] of malformed) {
  test("does not open when the redeem answer is " + name, async (t) => {
    const house = remote("House", () => response);
    const output = setup(t, house.home);

    await deliver(uri());

    assert.equal(house.requests.length, 1);
    assert.deepEqual(output.opened, []);
    assertNoPrompt();
    assertNothingLeaked(output, ticket, storageKey);
  });
}

test("does not open when the home switches while redeeming", async (t) => {
  const pending = deferred<unknown>();
  const house = remote("House", () => pending.promise);
  const cabin = remote("Cabin", () => {
    throw new Error("the other home is never asked");
  });
  const output = setup(t, house.home);

  const delivered = deliver(uri());
  await settle();
  assert.equal(house.requests.length, 1);

  output.state.current = cabin.home;
  pending.resolve({
    kind: "automation",
    id: "automation.porch_lights",
    key: storageKey,
  });
  await delivered;
  await settle();

  assert.deepEqual(output.opened, []);
  assert.deepEqual(cabin.requests, []);
  assertNoPrompt();
  assertNothingLeaked(output, ticket, storageKey);
});

test("does not open when the home disconnects while redeeming", async (t) => {
  const pending = deferred<unknown>();
  const house = remote("House", () => pending.promise);
  const output = setup(t, house.home);

  const delivered = deliver(uri());
  await settle();

  output.state.current = undefined;
  pending.resolve({
    kind: "script",
    id: "script.good_night",
    key: storageKey,
  });
  await delivered;
  await settle();

  assert.deepEqual(output.opened, []);
  assertNoPrompt();
  assertNothingLeaked(output, ticket, storageKey);
});

test("does not open when the home reconnects as a new session while redeeming", async (t) => {
  const pending = deferred<unknown>();
  const house = remote("House", () => pending.promise);
  // Same home and name, but a new connection: the ticket belonged to the old one.
  const again = remote("House", () => {
    throw new Error("the new session is never asked");
  });
  const output = setup(t, house.home);

  const delivered = deliver(uri());
  await settle();

  output.state.current = again.home;
  pending.resolve({
    kind: "automation",
    id: "automation.porch_lights",
    key: storageKey,
  });
  await delivered;
  await settle();

  assert.deepEqual(output.opened, []);
  assert.deepEqual(again.requests, []);
});

test("a failed redeem opens nothing and leaks neither ticket nor server text", async (t) => {
  const secret = "internal detail " + storageKey;
  const house = remote("House", (fields) => {
    const failure = new Error(
      "redeem failed for " + String(fields?.ticket) + ": " + secret,
    );
    Object.assign(failure, { code: "invalid_ticket", ticket: fields?.ticket });
    throw failure;
  });
  const output = setup(t, house.home);

  await deliver(uri());

  assert.equal(house.requests.length, 1);
  assert.deepEqual(output.opened, []);
  assertNoPrompt();
  assertNothingLeaked(output, ticket, storageKey);
});

test("a failed redeem that rejects with a plain value leaks nothing", async (t) => {
  const house = remote("House", () => Promise.reject(ticket));
  const output = setup(t, house.home);

  await deliver(uri());

  assert.deepEqual(output.opened, []);
  assertNothingLeaked(output, ticket);
});

test("a failed open leaks neither ticket nor key", async (t) => {
  const house = remote("House", () => ({
    kind: "automation",
    id: "automation.porch_lights",
    key: storageKey,
  }));
  editor.handler = undefined;
  editor.messages = [];
  editor.prompts = [];
  const subscriptions: { dispose(): void }[] = [];
  const logged: string[] = [];
  const original = console.error;
  console.error = (...parts: unknown[]) => {
    logged.push(parts.map((part) => describe(part)).join(" "));
  };
  t.after(() => {
    console.error = original;
    for (const subscription of subscriptions) subscription.dispose();
  });

  registerHandoff(
    {
      subscriptions,
      extension: { id: "frenck.spook" },
    } as unknown as ExtensionContext,
    () => house.home,
    async (_home, _ref, key) => {
      throw new Error("could not open " + key + " from " + ticket);
    },
    () => assert.fail("no template"),
    { connect: () => assert.fail("already connected") },
  );

  await deliver(uri());

  assert.equal(house.requests.length, 1);
  assertNoPrompt();
  assertNothingLeaked({ logged }, ticket, storageKey);
});

test("an invalid URI does not throw out of the handler", async (t) => {
  setup(t, remote("House", () => ({})).home);

  assert.ok(editor.handler);
  await assert.doesNotReject(async () => {
    await editor.handler!.handleUri(uri({ query: "ticket=nope" }));
  });
});

test("a failed redeem does not throw out of the handler", async (t) => {
  setup(
    t,
    remote("House", () => {
      throw new Error("gone");
    }).home,
  );

  assert.ok(editor.handler);
  await assert.doesNotReject(async () => {
    await editor.handler!.handleUri(uri());
  });
});
