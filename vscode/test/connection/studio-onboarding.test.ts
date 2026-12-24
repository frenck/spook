import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { join } from "node:path";
import { build } from "esbuild";
import type { ExtensionContext } from "vscode";
import { studioHome } from "../../src/connection/home.ts";
import { homeName } from "../../src/connection/home-name.ts";
import { studioConnection, studioFlow } from "../../src/desktop/studio.ts";
import {
  homeassistant,
  marketplace,
  version,
} from "../protocol/onboarding/catalog.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {
    executeCommand() {},
    registerCommand(name, run) { commands[name] = run; }
  };
  export const env = {}, window = { onDidChangeWindowState() {} }, workspace = {};
  export class FileSystemError extends Error {}
  export const FileType = { File: 1 }, ProgressLocation = { Window: 10 };
  export const Uri = { parse: value => value, joinPath: () => "" };
`);
const { commands, env, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { connectionController } =
  await import("../../src/connection/controller.ts");
hooks.deregister();

const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: homeassistant,
};
const app = { HASS_SERVER: "http://supervisor/core", HASS_TOKEN: "app-only" };
const flows = "http://supervisor/core/api/config/config_entries/flow";
const flow = { handler: "spook", flow_id: "a".repeat(32) };
const flush = async () => {
  for (let turn = 0; turn < 20; turn++)
    await new Promise((resolve) => setImmediate(resolve));
};

type Question = { message: string; detail: string; buttons: string[] };
type Answer = (question: Question) => string | undefined | Promise<undefined>;

// A home behind the Supervisor. Installing and setting up change what it says.
function home(
  t: TestContext,
  {
    spook = "missing",
    trusted = true,
    name = "Kitchen",
    browser = "https://browser.example/",
    refused = false,
  }: {
    spook?: "missing" | "unconfigured" | "disabled" | "ready" | "away";
    trusted?: boolean;
    name?: string;
    browser?: string;
    refused?: boolean;
  } = {},
) {
  const state = { spook };
  const catalog = marketplace();
  const sent: string[] = [];
  const sockets: string[] = [];
  const requests: { method: string; url: string; authorization: string }[] = [];
  const questions: Question[] = [];
  const notices: Question[] = [];
  const opened: string[] = [];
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
        : { result: { domain: "spook" } };
    if (type === "config_entries/get")
      return {
        result:
          state.spook === "disabled"
            ? [{ domain: "spook", state: "not_loaded", disabled_by: "user" }]
            : [],
      };
    const result = await catalog.request(type, fields);
    if (type.endsWith("/install")) state.spook = "unconfigured";
    return { result };
  }

  class Socket {
    onmessage?: (message: { data: string }) => void;
    onclose?: () => void;
    constructor(url: string) {
      sockets.push(url);
      if (state.spook === "away") queueMicrotask(() => this.onclose?.());
      else this.receive({ type: "auth_required" });
    }
    receive(frame: unknown) {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }));
    }
    send(data: string) {
      const { type, id, ...fields } = JSON.parse(data);
      if (type === "auth") {
        assert.equal(fields.access_token, app.HASS_TOKEN);
        this.receive({ type: "auth_ok", ha_version: homeassistant });
        return;
      }
      assert.ok(!data.includes(app.HASS_TOKEN));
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
    close() {}
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { authorization } = Object.fromEntries(new Headers(init.headers));
    requests.push({ method: init.method!, url, authorization });
    assert.equal(init.redirect, "error");
    if (refused) return new Response("Bad gateway", { status: 502 });
    if (init.method === "DELETE") return Response.json({});
    if (url === flows)
      return Response.json({
        ...flow,
        type: "form",
        step_id: "user",
        data_schema: [],
      });
    state.spook = "ready";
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
  window.withProgress = (_: unknown, run: (...args: unknown[]) => unknown) =>
    run({ report() {} }, { onCancellationRequested: () => ({ dispose() {} }) });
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
    get: () => browser,
    async update(_: string, value: string) {
      browser = value;
    },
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
    () => {},
  );
  t.after(() => {
    context.subscriptions[0].dispose();
    globalThis.WebSocket = original;

    // Whatever happened, this holds.
    for (const { message, detail } of [...questions, ...notices])
      assert.doesNotMatch(
        message + detail,
        /studio-code-server\.invalid|app-only|supervisor/,
      );
    for (const url of sockets)
      assert.equal(url, "ws://supervisor/core/websocket");
    for (const { url, authorization } of requests) {
      assert.ok(url === flows || url === flows + "/" + flow.flow_id);
      assert.equal(authorization, "Bearer app-only");
    }
  });
  return {
    ...controller,
    state,
    catalog,
    sent,
    sockets,
    requests,
    questions,
    notices,
    opened,
    answers,
    installs: () => sent.filter((type) => type.endsWith("/install")).length,
  };
}

const first: Answer = ({ buttons }) => buttons[0];

test("connecting in Studio installs and sets up Spook, and asks before each", async (t) => {
  const h = home(t);
  h.answers.question = ({ buttons }) => {
    assert.equal(h.installs(), h.questions.length - 1);
    assert.equal(h.requests.length, h.questions.length - 1);
    return buttons[0];
  };
  const remote = await h.select();
  assert.equal(remote?.home, studioHome);
  assert.deepEqual(
    h.questions.map(({ message, buttons }) => [message, ...buttons]),
    [
      [
        "Install Spook on Kitchen?",
        "Install Spook",
        "Continue in Home Assistant",
      ],
      [
        "Set Up Spook on Kitchen?",
        "Set Up Spook",
        "Continue in Home Assistant",
      ],
    ],
  );
  assert.match(h.questions[0].detail, /frenck\/spook v6\.1\.0/);
  assert.deepEqual(
    h.requests.map(({ method, url }) => [method, url]),
    [
      ["POST", flows],
      ["POST", flows + "/" + flow.flow_id],
    ],
  );
  assert.deepEqual(h.notices, []);
});

test("a home without a name still gets a question that makes sense", async (t) => {
  const h = home(t, { name: " " });
  h.answers.question = first;
  const remote = await h.select();
  assert.equal(h.questions[0].message, "Install Spook on Home Assistant?");
  assert.equal(homeName(remote!), "Studio Code Server");
});

for (const spook of ["missing", "unconfigured"] as const) {
  test(`Studio startup says nothing when Spook is ${spook}, connecting does`, async (t) => {
    const h = home(t, { spook });
    h.start();
    await h.startup();
    await flush();
    assert.equal(h.sockets.length, 1);
    assert.deepEqual([h.questions, h.notices, h.requests], [[], [], []]);

    await commands["spook.reconnect"]();
    assert.equal(h.questions.length, 1);
  });

  test(`no when Spook is ${spook} stays no until somebody connects again`, async (t) => {
    const h = home(t, { spook });
    h.start();
    await h.startup();
    assert.equal(await h.select(), undefined);
    await flush();
    assert.equal(h.questions.length, 1);
    assert.deepEqual(h.notices, []);
    assert.equal(h.installs(), 0);
    assert.equal(h.session.current, undefined);
    if (spook === "unconfigured")
      assert.deepEqual(
        h.requests.map(({ method }) => method),
        ["POST", "DELETE"],
      );

    await h.linked(studioHome);
    assert.equal(h.questions.length, 2);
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
  assert.equal(h.questions.length, 1);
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

for (const spook of ["missing", "unconfigured"] as const) {
  test(`disconnecting during the question when Spook is ${spook} changes nothing`, async (t) => {
    const h = home(t, { spook });
    let answer!: () => void;
    h.answers.question = () =>
      new Promise((resolve) => {
        answer = () => resolve(undefined);
      });
    const connecting = h.select();
    await flush();
    assert.equal(h.questions.length, 1);
    h.disconnect();
    answer();
    assert.equal(await connecting, undefined);
    await flush();
    assert.equal(h.installs(), 0);
    assert.equal(h.state.spook, spook);
    assert.deepEqual(h.notices, []);
    assert.deepEqual(
      h.requests.map(({ method }) => method),
      spook === "missing" ? [] : ["POST", "DELETE"],
    );
  });
}

test("no to the second question keeps what the first one installed", async (t) => {
  const h = home(t);
  h.answers.question = ({ buttons }) =>
    buttons[0] === "Install Spook" ? buttons[0] : undefined;
  assert.equal(await h.select(), undefined);
  assert.equal(h.questions.length, 2);
  assert.equal(h.installs(), 1);
  assert.equal(h.state.spook, "unconfigured");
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

test("without a way in, setting up becomes the button to Home Assistant", async (t) => {
  const h = home(t, { spook: "unconfigured", refused: true });
  h.answers.notice = ({ buttons }) =>
    buttons.includes("Set Up Spook") ? "Set Up Spook" : undefined;
  await h.select();
  assert.deepEqual(h.questions, []);
  assert.deepEqual(h.opened, [
    "https://browser.example/config/integrations/dashboard/add?domain=spook",
  ]);
});

test("the button asks for the browser address when nobody filled it in", async (t) => {
  const h = home(t, { browser: "" });
  h.answers.question = ({ buttons }) => buttons[1];
  h.answers.notice = first;
  window.showInputBox = async () => undefined;
  await h.select();
  assert.deepEqual(h.opened, []);
  assert.equal(h.notices.length, 1);

  window.showInputBox = async ({ value }: { value: string }) => {
    assert.equal(value, "");
    return "https://mine.example";
  };
  h.answers.notice = ({ buttons }) =>
    buttons.includes("Open Marketplace") ? "Open Marketplace" : undefined;
  await h.select();
  assert.equal(h.opened.length, 1);
  assert.match(
    h.opened[0],
    /^https:\/\/mine\.example\/marketplace\/_my_redirect\//,
  );
});

test("a browser address that cannot be used says so", async (t) => {
  const h = home(t, { spook: "disabled", browser: "http://supervisor/core" });
  h.answers.notice = first;
  await h.select();
  assert.deepEqual(h.opened, []);
  assert.match(h.notices.at(-1)!.message, /browser address/);
});

for (const [reason, change] of [
  [
    "a notice nobody accepted",
    (h: ReturnType<typeof home>) => (h.catalog.info.warning_accepted = false),
  ],
  [
    "a Marketplace that is off",
    (h: ReturnType<typeof home>) => (h.catalog.info.stage = "disabled"),
  ],
  [
    "another version",
    (h: ReturnType<typeof home>) =>
      (h.catalog.items[0].available_version = "v7.0.0"),
  ],
] as const) {
  test(`${reason} leaves installing to Home Assistant`, async (t) => {
    const h = home(t);
    change(h);
    await h.select();
    assert.deepEqual(h.questions, []);
    assert.equal(h.installs(), 0);
    assert.deepEqual(h.notices[0].buttons, [
      "Open Marketplace",
      "Retry Connection",
    ]);
  });
}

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
    entryPoints: [join(import.meta.dirname, "../../src/extension.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "cjs",
    external: ["vscode"],
    logLevel: "silent",
  });
  assert.doesNotMatch(outputFiles[0].text, /supervisor\/core|HASS_TOKEN/);
});
