import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { build } from "esbuild";
import type { ExtensionContext } from "vscode";

import { studioHome } from "../../src/connection/home.ts";
import type { Unready } from "../../src/connection/status-bar.ts";
import { studioConnection, studioFlow } from "../../src/desktop/studio.ts";
import { fakeVscode } from "../fake-vscode.ts";
import {
  homeassistant,
  marketplace,
  version,
} from "../protocol/onboarding/catalog.ts";
import { turns as flush } from "../wait-for.ts";

const { commands, env, window, workspace } = fakeVscode({
  commands: {
    executeCommand() {},
  },
  window: { onDidChangeWindowState() {} },
  Uri: { parse: String, joinPath: () => "" },
});

const { connectionController } =
  await import("../../src/connection/controller.ts");

const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: homeassistant,
};
const app = { HASS_SERVER: "http://supervisor/core", HASS_TOKEN: "app-only" };
const flows = "http://supervisor/core/api/config/config_entries/flow";
const flow = { handler: "spook", flow_id: "a".repeat(32) };

const ingress = "api/hassio_ingress/" + "s".repeat(43) + "/";
const second = 1000;
const minute = 60 * second;

// "early" is one from before the editor.
type Spook =
  | "missing"
  | "unconfigured"
  | "disabled"
  | "early"
  | "starting"
  | "ready"
  | "away";
type Question = { message: string; detail: string; buttons: string[] };
type Answer = (question: Question) => string | undefined | Promise<undefined>;

const entries: { [spook in Spook]?: object[] } = {
  disabled: [{ domain: "spook", state: "not_loaded", disabled_by: "user" }],
  early: [{ domain: "spook", state: "loaded" }],
  starting: [{ domain: "spook", state: "not_loaded" }],
  ready: [{ domain: "spook", state: "loaded" }],
};

// A home behind the Supervisor. A person installs and sets up Spook there, and
// what a test puts in `state` is what they did.
function home(
  t: TestContext,
  {
    spook = "missing",
    trusted = true,
    name = "Kitchen",
    page = "https://browser.example/",
    refused = false,
    accepted = false,
  }: {
    spook?: Spook;
    trusted?: boolean;
    name?: string;
    // Where the browser has Home Assistant, with this app inside it.
    page?: string;
    refused?: boolean;
    accepted?: boolean;
  } = {},
) {
  // Home Assistant can restart right after it says how its Spook is.
  const state = { spook, restarts: false };
  const catalog = marketplace({ accepted });
  const sent: string[] = [];
  const sockets: Socket[] = [];
  const requests: { method: string; url: string; authorization: string }[] = [];
  const questions: Question[] = [];
  const notices: Question[] = [];
  const opened: string[] = [];
  const waiting: { title: string; open: boolean; cancel: () => void }[] = [];
  let shown: Unready | undefined;
  const answers: { question: Answer; notice: Answer } = {
    question: () => undefined,
    notice: () => undefined,
  };

  async function reply(type: string, fields: Record<string, unknown>) {
    if (type === "spook/editor/compatibility") {
      if (state.spook !== "ready") return { error: "unknown_command" };
      return {
        result: {
          ...contract,
          protocol: 1,
          capabilities: [],
          version,
          reason: null,
        },
      };
    }
    if (type === "auth/current_user") return { result: { is_admin: true } };
    if (type === "get_config") return { result: { location_name: name } };
    if (type === "manifest/get")
      return state.spook === "missing"
        ? { error: "not_found" }
        : {
            result: {
              domain: "spook",
              version: state.spook === "early" ? "6.1.0" : version,
            },
          };
    if (type === "config_entries/get") {
      const result = entries[state.spook] ?? [];
      if (state.restarts) state.spook = "away";
      state.restarts = false;
      return { result };
    }
    return { result: await catalog.request(type, fields) };
  }

  class Socket {
    onmessage?: (message: { data: string }) => void;
    onclose?: () => void;
    closed = false;
    silent = false;
    readonly url: string;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
      if (state.spook === "away") queueMicrotask(() => this.onclose?.());
      else this.receive({ type: "auth_required" });
    }
    receive(frame: unknown) {
      queueMicrotask(() => {
        if (!this.silent) this.onmessage?.({ data: JSON.stringify(frame) });
      });
    }
    send(data: string) {
      const { type, id, ...fields } = JSON.parse(data);
      if (type === "auth") {
        assert.equal(fields.access_token, app.HASS_TOKEN);
        this.receive({ type: "auth_ok", ha_version: homeassistant });
        return;
      }
      assert.ok(!data.includes(app.HASS_TOKEN));
      if (type === "ping") {
        this.receive({ type: "pong", id });
        return;
      }
      sent.push(type);
      void reply(type, fields).then(({ result, error }) =>
        this.receive({
          type: "result",
          id,
          success: !error,
          result,
          error: { code: error },
        }),
      );
    }
    close() {
      this.closed = true;
    }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { authorization } = Object.fromEntries(new Headers(init.headers));
    requests.push({ method: init.method!, url, authorization });
    assert.equal(init.redirect, "error");
    if (state.spook === "away") throw new TypeError("fetch failed");
    if (refused) return new Response("Bad gateway", { status: 502 });
    if (init.method === "DELETE") return Response.json({});
    if (state.spook === "ready")
      return Response.json({
        ...flow,
        type: "abort",
        reason: "single_instance_allowed",
      });
    if (url === flows)
      return Response.json({
        ...flow,
        type: "form",
        step_id: "user",
        data_schema: [],
      });
    state.spook = state.restarts ? "away" : "ready";
    state.restarts = false;
    return Response.json({
      ...flow,
      type: "create_entry",
      result: { domain: "spook" },
    });
  });

  function ask(asked: Question[], kind: keyof typeof answers) {
    return async (message: string, ...rest: unknown[]) => {
      const options = rest.filter(
        (item): item is { title?: string; detail?: string } =>
          typeof item === "object",
      );
      const buttons = options.filter((item) => item.title);
      const question = {
        message,
        detail: options.find((item) => item.detail)?.detail ?? "",
        buttons: buttons.map((item) => item.title!),
      };
      asked.push(question);
      const title = await answers[kind](question);
      return buttons.find((item) => item.title === title);
    };
  }
  window.showWarningMessage = ask(questions, "question");
  window.showInformationMessage = ask(notices, "notice");
  window.showErrorMessage = ask(notices, "notice");
  window.state = { focused: true };
  window.withProgress = async (
    { title }: { title: string },
    run: (...args: unknown[]) => Promise<void>,
  ) => {
    const notice = { title, open: true, cancel() {} };
    waiting.push(notice);
    await run(
      { report() {} },
      {
        onCancellationRequested(listener: () => void) {
          notice.cancel = listener;
        },
      },
    );
    notice.open = false;
  };
  env.asExternalUri = async () => page + ingress + "proxy/8123/";
  env.openExternal = async (url: string) => {
    opened.push(url);
    return true;
  };
  workspace.isTrusted = trusted;
  workspace.workspaceFolders = [{ uri: { scheme: "file" } }];
  workspace.fs = {
    readFile: async () => new TextEncoder().encode(JSON.stringify(contract)),
  };
  workspace.getConfiguration = () => ({
    get: () => "",
    update: () => assert.fail("The browser has the address already"),
  });

  const context = {
    extension: { packageJSON: { version } },
    extensionUri: {},
    subscriptions: [],
    workspaceState: { get: () => studioHome, update() {} },
  } as unknown as ExtensionContext;
  const isTrusted = () => workspace.isTrusted;
  const controller = connectionController(
    context,
    {
      desktop: true,
      inStudio: true,
      pick: async () => ({ home: studioHome, name: "Studio Code Server" }),
      signIn: async () => undefined,
      refresh: async () => undefined,
      askAddress: async () => assert.fail("The home of the app has no address"),
      studio: studioConnection(app, isTrusted),
      studioFlow: studioFlow(app, isTrusted),
    },
    undefined,
    (_remote, _away, unready) => (shown = unready),
  );
  t.after(() => {
    context.subscriptions[0].dispose();
    globalThis.WebSocket = original;

    // Whatever happened, this holds.
    assert.ok(!sent.some((type) => type.startsWith("marketplace/")));
    const texts = [
      ...[...questions, ...notices].map(
        (asked) => asked.message + asked.detail,
      ),
      ...waiting.map(({ title }) => title),
      ...opened,
    ];
    for (const text of texts)
      assert.doesNotMatch(
        text,
        /studio-code-server\.invalid|app-only|supervisor|hassio_ingress/,
      );
    for (const { url } of sockets)
      assert.equal(url, "ws://supervisor/core/websocket");
    for (const { url, authorization } of requests) {
      assert.ok(url === flows || url === flows + "/" + flow.flow_id);
      assert.equal(authorization, "Bearer app-only");
    }
  });
  return {
    ...controller,
    dispose: () => controller.dispose(),
    state,
    sent,
    sockets,
    requests,
    questions,
    notices,
    opened,
    answers,
    waiting,
    shown: () => shown?.issue,
    open: () => sockets.filter(({ closed }) => !closed).length,
    // Home Assistant goes down, with every connection it has.
    goDown() {
      state.spook = "away";
      for (const socket of sockets) if (!socket.closed) socket.onclose?.();
    },
    // The same without a word, like when it loses its power.
    goSilent() {
      state.spook = "away";
      for (const socket of sockets) socket.silent = true;
    },
  };
}

const first: Answer = ({ buttons }) => buttons[0];

// Somebody starts connecting, and goes to the Marketplace or the updates.
async function atMarketplace(
  t: TestContext,
  options?: Parameters<typeof home>[1],
) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const h = home(t, options);
  h.answers.notice = first;
  h.start();
  await h.startup();
  const connecting = h.select({ home: studioHome });
  await flush();
  assert.equal(h.opened.length, 1);
  return { ...h, connecting };
}

async function pass(t: TestContext, time: number) {
  for (let passed = 0; passed < time; passed += second) {
    t.mock.timers.tick(second);
    await flush();
  }
}

test("Spook that is installed in the Marketplace is noticed, set up and connected", async (t) => {
  const h = await atMarketplace(t);
  assert.deepEqual(h.questions, []);
  assert.deepEqual(
    h.notices.map(({ message, buttons }) => [message, ...buttons]),
    [
      [
        "Home Assistant · Spook isn’t installed yet. Install it in the Marketplace of Home Assistant, then come back here.",
        "Open Marketplace",
        "Retry Connection",
      ],
    ],
  );
  assert.deepEqual(h.opened, [
    "https://browser.example/marketplace/_my_redirect/marketplace_repository?owner=frenck&repository=spook&category=integration",
  ]);

  await pass(t, minute);
  assert.deepEqual(
    h.waiting.map(({ title, open }) => [title, open]),
    [["Waiting until Spook is ready on Home Assistant…", true]],
  );
  assert.equal(h.shown(), "missing");

  h.state.spook = "unconfigured";
  h.answers.question = first;
  await pass(t, 3 * second);
  const remote = await h.connecting;
  assert.equal(remote?.home, studioHome);
  assert.deepEqual(
    h.questions.map(({ message, buttons }) => [message, ...buttons]),
    [
      [
        "Set Up Spook on Kitchen?",
        "Set Up Spook",
        "Continue in Home Assistant",
      ],
    ],
  );
  assert.deepEqual(
    h.requests.map(({ method, url }) => [method, url]),
    [
      ["POST", flows],
      ["POST", flows + "/" + flow.flow_id],
    ],
  );
  assert.equal(h.notices.length, 1);
  assert.ok(!h.waiting[0].open);
  assert.equal(h.shown(), undefined);
});

test("a Spook from before the editor connects by itself after its update", async (t) => {
  const h = await atMarketplace(t, { spook: "early" });
  const [{ message, buttons }] = h.notices;
  assert.match(message, /needs Spook 6\.2\.0 or later in Home Assistant/);
  assert.deepEqual(buttons, ["Open Update", "Retry Connection"]);
  assert.deepEqual(h.opened, ["https://browser.example/config/updates"]);

  await pass(t, minute);
  assert.equal(h.shown(), "outdated");
  assert.ok(h.waiting[0].open);

  h.goDown();
  await pass(t, minute);
  h.state.spook = "starting";
  await pass(t, 20 * second);
  h.state.spook = "ready";
  await pass(t, 20 * second);
  assert.equal((await h.connecting)?.home, studioHome);
  assert.deepEqual([h.questions, h.requests], [[], []]);
  assert.equal(h.notices.length, 1);
  assert.ok(!h.waiting[0].open);
  assert.equal(h.shown(), undefined);
});

test("waiting takes one connection, and one small question at a time", async (t) => {
  const h = await atMarketplace(t);
  await pass(t, minute);
  const asked = h.sent.length;
  const connections = h.sockets.length;
  assert.equal(h.open(), 1);

  await pass(t, minute);
  assert.equal(h.sockets.length, connections);
  assert.deepEqual([...new Set(h.sent.slice(asked))].sort(), [
    "auth/current_user",
    "manifest/get",
  ]);
  assert.ok(h.sent.length - asked <= 40);
  h.dispose();
});

test("Spook that is set up in Home Assistant as well connects without a question", async (t) => {
  const h = await atMarketplace(t);
  await pass(t, minute);
  h.state.spook = "ready";
  await pass(t, 3 * second);
  assert.equal((await h.connecting)?.home, studioHome);
  assert.deepEqual([h.questions, h.requests], [[], []]);
  assert.equal(h.notices.length, 1);
});

test("the question about setup waits until somebody looks at this window", async (t) => {
  const h = await atMarketplace(t);
  window.state = { focused: false };
  h.state.spook = "unconfigured";
  await pass(t, minute);
  assert.deepEqual([h.questions, h.requests], [[], []]);
  assert.ok(h.waiting[0].open);

  window.state = { focused: true };
  await pass(t, 3 * second);
  assert.equal(h.questions.length, 1);
  assert.equal(await h.connecting, undefined);
  assert.equal(h.shown(), "unconfigured");
});

test("a restart of Home Assistant is part of the wait", async (t) => {
  const h = await atMarketplace(t);
  await pass(t, minute);
  h.goDown();
  const connections = h.sockets.length;
  await pass(t, 2 * minute);
  assert.ok(h.waiting[0].open);
  assert.ok(h.sockets.length - connections <= 12);

  // It answers before Spook runs.
  h.state.spook = "starting";
  await pass(t, minute);
  assert.ok(h.waiting[0].open);

  h.state.spook = "ready";
  await pass(t, 3 * second);
  assert.equal((await h.connecting)?.home, studioHome);
  assert.equal(h.waiting.length, 1);
  assert.equal(h.notices.length, 1);
});

for (const spook of ["ready", "unconfigured"] as const) {
  test(`a restart right after Spook is found ${spook} is part of the wait`, async (t) => {
    const h = await atMarketplace(t);
    h.answers.question = first;
    await pass(t, minute);
    Object.assign(h.state, { spook, restarts: true });
    await pass(t, 5 * minute);
    assert.equal(h.state.spook, "away");
    assert.ok(h.waiting[0].open);
    assert.equal(h.notices.length, 1);

    h.state.spook = spook;
    await pass(t, 10 * second);
    assert.equal((await h.connecting)?.home, studioHome);
    assert.equal(h.questions.length, spook === "ready" ? 0 : 1);
    assert.equal(h.notices.length, 1);
  });
}

test("a restart right after setting up Spook is part of the wait", async (t) => {
  const h = await atMarketplace(t);
  h.answers.question = ({ buttons }) => {
    h.state.restarts = true;
    return buttons[0];
  };
  h.state.spook = "unconfigured";
  await pass(t, 5 * minute);
  assert.equal(h.state.spook, "away");
  assert.equal(h.questions.length, 1);
  assert.equal(h.notices.length, 1);

  h.state.spook = "ready";
  await pass(t, 10 * second);
  assert.equal((await h.connecting)?.home, studioHome);
});

for (const how of ["goDown", "goSilent"] as const)
  test(`a restart while setting up Spook is part of the wait as well: ${how}`, async (t) => {
    const h = await atMarketplace(t);
    h.answers.question = ({ buttons }) => {
      h[how]();
      return buttons[0];
    };
    h.state.spook = "unconfigured";
    await pass(t, minute);
    assert.equal(h.questions.length, 1);
    assert.equal(h.notices.length, 1);
    assert.ok(h.waiting.at(-1)!.open);

    h.state.spook = "ready";
    await pass(t, 10 * second);
    assert.equal((await h.connecting)?.home, studioHome);
  });

test("connecting again after the setup and a restart starts over", async (t) => {
  const h = await atMarketplace(t);
  h.answers.question = ({ buttons }) => {
    h.state.restarts = true;
    return buttons[0];
  };
  h.state.spook = "unconfigured";
  await pass(t, minute);
  assert.equal(h.state.spook, "away");
  assert.ok(h.waiting.at(-1)!.open);

  h.state.spook = "ready";
  const again = h.select({ home: studioHome });
  assert.equal(await h.connecting, undefined);
  assert.ok(!h.waiting.some(({ open }) => open));
  assert.equal((await again)?.home, studioHome);
});

test("a restart gets no more time than the wait it is part of", async (t) => {
  const h = await atMarketplace(t);
  h.answers.notice = () => undefined;
  await pass(t, 20 * minute);
  Object.assign(h.state, { spook: "ready", restarts: true });
  await pass(t, 9 * minute);
  assert.equal(h.notices.length, 1);
  await pass(t, 2 * minute);
  assert.equal(await h.connecting, undefined);
  assert.deepEqual(h.notices.at(-1)!.buttons, ["Try Again"]);
});

for (const [spook, issue] of [
  ["unconfigured", "unconfigured"],
  ["starting", "inactive"],
] as const) {
  test(`what the wait finds is on the screen when it is cancelled: ${spook}`, async (t) => {
    const h = await atMarketplace(t);
    window.state = { focused: false };
    await pass(t, minute);
    assert.equal(h.shown(), "missing");
    h.state.spook = spook;
    await pass(t, 3 * second);
    assert.equal(h.shown(), issue);

    h.waiting[0].cancel();
    assert.equal(await h.connecting, undefined);
    assert.equal(h.shown(), issue);
  });
}

test("a home that starts without Spook running says so over a new connection too", async (t) => {
  const h = await atMarketplace(t);
  h.goDown();
  await pass(t, minute);
  h.state.spook = "starting";
  await pass(t, 10 * second);
  assert.equal(h.shown(), "inactive");
});

test("asking for the home again shows an offer that nobody saw once more", async (t) => {
  const h = home(t);
  h.answers.notice = () => new Promise<undefined>(() => {});
  const connecting = h.select({ home: studioHome });
  await flush();
  void h.select({ home: studioHome });
  assert.equal(await connecting, undefined);
  await flush();
  assert.equal(h.notices.length, 2);
});

for (const [how, stop] of [
  ["Cancel", (h) => h.waiting[0].cancel()],
  ["disconnecting", (h) => void h.disconnect()],
  ["closing the window", (h) => h.dispose()],
] as const satisfies [
  string,
  (h: Awaited<ReturnType<typeof atMarketplace>>) => void,
][]) {
  test(`${how} ends the wait for good`, async (t) => {
    const h = await atMarketplace(t);
    await pass(t, minute);
    stop(h);
    assert.equal(await h.connecting, undefined);
    assert.ok(!h.waiting[0].open);

    const asked = h.sent.length;
    const connections = h.sockets.length;
    h.state.spook = "ready";
    await pass(t, 2 * minute);
    assert.equal(h.sent.length, asked);
    assert.equal(h.sockets.length, connections);
    assert.equal(h.session.current, undefined);
    assert.equal(h.notices.length, 1);
    if (how === "Cancel") assert.equal(h.shown(), "missing");
    if (how === "disconnecting") assert.equal(h.shown(), undefined);
  });
}

test("starting over during the wait opens the Marketplace once more", async (t) => {
  const h = await atMarketplace(t);
  await pass(t, minute);
  const again = h.select({ home: studioHome });
  assert.equal(await h.connecting, undefined);
  await flush();
  await pass(t, minute);
  assert.equal(h.opened.length, 2);
  assert.deepEqual(
    h.waiting.map(({ open }) => open),
    [false, true],
  );

  h.state.spook = "ready";
  await pass(t, 3 * second);
  assert.equal((await again)?.home, studioHome);
});

test("after half an hour the wait ends with the way to go on", async (t) => {
  const h = await atMarketplace(t);
  h.answers.notice = () => undefined;
  await pass(t, 29 * minute);
  assert.equal(h.notices.length, 1);
  await pass(t, 2 * minute);
  assert.equal(await h.connecting, undefined);
  assert.ok(!h.waiting[0].open);
  assert.equal(h.notices.length, 2);
  assert.deepEqual(h.notices[1], h.notices[0]);
  assert.equal(h.shown(), "missing");
});

test("nobody at home for half an hour ends the wait as well", async (t) => {
  const h = await atMarketplace(t);
  h.answers.notice = () => undefined;
  h.goDown();
  await pass(t, 31 * minute);
  assert.equal(await h.connecting, undefined);
  assert.deepEqual(h.notices.at(-1)!.buttons, ["Try Again"]);
});

test("what else keeps Spook from running says so instead of waiting on", async (t) => {
  const h = await atMarketplace(t);
  h.answers.notice = () => undefined;
  h.state.spook = "disabled";
  await pass(t, 3 * second);
  assert.equal(await h.connecting, undefined);
  assert.match(h.notices[1].message, /Spook is disabled/);
  assert.equal(h.shown(), "disabled");
});

for (const spook of ["missing", "unconfigured"] as const) {
  test(`Studio startup says nothing when Spook is ${spook}, connecting does`, async (t) => {
    const h = home(t, { spook });
    h.start();
    await h.startup();
    await flush();
    assert.equal(h.sockets.length, 1);
    assert.deepEqual([h.questions, h.notices, h.requests], [[], [], []]);
    assert.equal(h.shown(), spook);

    await commands["spook.reconnect"]();
    assert.equal(h.questions.length + h.notices.length, 1);
  });

  test(`no when Spook is ${spook} stays no until somebody connects again`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const h = home(t, { spook });
    const asked = () => h.questions.length + h.notices.length;
    h.start();
    await h.startup();
    assert.equal(await h.select(), undefined);
    await pass(t, minute);
    assert.equal(asked(), 1);
    assert.deepEqual([h.opened, h.waiting], [[], []]);
    assert.equal(h.session.current, undefined);
    assert.equal(h.shown(), spook);
    assert.deepEqual(
      h.requests.map(({ method }) => method),
      spook === "missing" ? [] : ["POST", "DELETE"],
    );

    await h.linked(studioHome);
    assert.equal(asked(), 2);
  });
}

test("trying again while Studio is still retrying leads to the offer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = home(t, { spook: "away" });
  h.start();
  await flush();
  assert.equal(h.sockets.length, 1);

  h.state.spook = "missing";
  await commands["spook.tryAgain"]();
  assert.equal(h.notices.length, 1);
});

test("a retry that nobody asked for finds no Spook and stays silent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = home(t, { spook: "away" });
  h.start();
  await flush();
  h.state.spook = "missing";
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(h.sockets.length, 2);
  assert.deepEqual([h.questions, h.notices], [[], []]);
});

test("disconnecting during the question about setup changes nothing", async (t) => {
  const h = home(t, { spook: "unconfigured" });
  let answer!: () => void;
  h.answers.question = () =>
    new Promise((resolve) => {
      answer = () => resolve(undefined);
    });
  const connecting = h.select();
  await flush();
  assert.equal(h.questions.length, 1);
  void h.disconnect();
  answer();
  assert.equal(await connecting, undefined);
  await flush();
  assert.equal(h.state.spook, "unconfigured");
  assert.deepEqual(h.notices, []);
  assert.deepEqual(
    h.requests.map(({ method }) => method),
    ["POST", "DELETE"],
  );
});

test("Spook that got set up in Home Assistant during the question just connects", async (t) => {
  const h = home(t, { spook: "unconfigured" });
  h.answers.question = ({ buttons }) => {
    h.state.spook = "ready";
    return buttons[0];
  };
  assert.equal((await h.select())?.home, studioHome);
  assert.equal(h.questions.length, 1);
  assert.deepEqual(h.notices, []);
});

test("an untrusted workspace never reaches the home of the app", async (t) => {
  const h = home(t, { trusted: false });
  h.answers.question = first;
  await h.select();
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0].message, /trusted/);
  assert.deepEqual([h.sockets, h.requests, h.questions], [[], [], []]);

  await assert.rejects(
    studioFlow(app, () => false)!(undefined, {}, new AbortController().signal),
  );
  assert.deepEqual(h.requests, []);
});

test("without a way in, setting up happens in Home Assistant and is noticed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const h = home(t, { spook: "unconfigured", refused: true });
  h.answers.notice = first;
  const connecting = h.select();
  await pass(t, minute);
  assert.deepEqual(h.questions, []);
  assert.deepEqual(h.notices[0].buttons, ["Set Up Spook", "Retry Connection"]);
  assert.deepEqual(h.opened, [
    "https://browser.example/config/integrations/dashboard/add?domain=spook",
  ]);
  assert.ok(h.waiting[0].open);

  h.state.spook = "ready";
  await pass(t, 3 * second);
  assert.equal((await connecting)?.home, studioHome);
  assert.equal(h.notices.length, 1);
});

test("a browser address that cannot be used says so", async (t) => {
  const h = home(t, { spook: "disabled" });
  workspace.getConfiguration = () => ({ get: () => "http://supervisor/core" });
  h.answers.notice = first;
  await h.select();
  assert.deepEqual(h.opened, []);
  assert.match(h.notices.at(-1)!.message, /browser address/);
});

test("an app never installs, whoever accepted what", async (t) => {
  const h = home(t, { accepted: true });
  h.answers.question = first;
  await h.select();
  assert.deepEqual(h.questions, []);
  assert.deepEqual(h.notices[0].buttons, [
    "Open Marketplace",
    "Retry Connection",
  ]);
});

test("a home of the app that does not answer gets no other address", async (t) => {
  const h = home(t, { spook: "away" });
  await h.select();
  await flush();
  assert.deepEqual(h.notices[0].buttons, ["Try Again"]);
});

test("a redirect never takes the credential of the app along", async (t) => {
  const asked: string[] = [];
  const { createServer } = await import("node:http");
  const elsewhere = createServer((request, response) => {
    asked.push(request.url!);
    response.end("{}");
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => elsewhere.once("listening", resolve));
  const { port } = elsewhere.address() as import("node:net").AddressInfo;
  const proxy = createServer((_, response) => {
    response
      .writeHead(307, { Location: `http://127.0.0.1:${port}/away` })
      .end();
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => proxy.once("listening", resolve));
  t.after(() => {
    elsewhere.close();
    proxy.close();
  });

  // The address is fixed, so only the network underneath can point elsewhere.
  const real = globalThis.fetch;
  const { port: entry } = proxy.address() as import("node:net").AddressInfo;
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    assert.equal(url, flows);
    return real(`http://127.0.0.1:${entry}/`, init);
  });
  await assert.rejects(
    studioFlow(app, () => true)!(undefined, {}, new AbortController().signal),
    (error: Error) => !String(error.stack).includes(app.HASS_TOKEN),
  );
  assert.deepEqual(asked, []);
});

test("only the app gets a way to set up through the Supervisor", () => {
  const trusted = () => true;
  for (const environment of [
    {},
    { ...app, HASS_SERVER: "https://supervisor.example/core" },
    { ...app, HASS_TOKEN: " " },
    { ...app, SUPERVISOR_TOKEN: "different" },
  ])
    assert.equal(studioFlow(environment, trusted), undefined);
});

test("the web build knows nothing about the Supervisor", async () => {
  const { outputFiles } = await build({
    entryPoints: [join(import.meta.dirname, "../../src/web.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "cjs",
    external: ["vscode"],
    logLevel: "silent",
  });
  assert.doesNotMatch(outputFiles[0].text, /supervisor\/core|HASS_TOKEN/);
});
