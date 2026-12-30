import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { ExtensionContext, MessageItem, Uri } from "vscode";

import type { ConnectionHost } from "../../src/connection/controller.ts";
import type { Address } from "../../src/connection/home.ts";
import type { Remote } from "../../src/connection/session.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeMemento } from "../storage.ts";
import { turns as flush } from "../wait-for.ts";

const { workspace, window } = fakeVscode({
  commands: { executeCommand() {} },
  window: { onDidChangeWindowState() {} },
  Uri: {
    parse: String,
    joinPath: (_, name) => ({ path: name }),
  },
});

const { connectionController } =
  await import("../../src/connection/controller.ts");
const { HomeProblem } = await import("../../src/connection/home-problem.ts");

const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};
const home = "http://homeassistant.local:8123/";
const gone = Object.assign(new Error("private"), { code: "EHOSTUNREACH" });

function socket(missing = false) {
  const s: any = {
    close() {
      s.closed = true;
    },
    send(raw: string) {
      const m = JSON.parse(raw);
      const say = (data: object) =>
        queueMicrotask(() => s.onmessage?.({ data: JSON.stringify(data) }));
      if (m.type === "auth")
        return say({ type: "auth_ok", ha_version: "2026.12.1" });
      const failure =
        missing &&
        {
          "spook/editor/compatibility": "unknown_command",
          "manifest/get": "not_found",
        }[m.type as string];
      if (failure)
        return say({
          type: "result",
          id: m.id,
          success: false,
          error: { code: failure },
        });
      say({
        type: "result",
        id: m.id,
        success: true,
        result:
          m.type === "spook/editor/compatibility"
            ? {
                ...contract,
                protocol: 1,
                version: "1.2.3",
                reason: null,
                capabilities: [],
              }
            : { is_admin: true },
      });
    },
  };
  setImmediate(() =>
    s.onmessage?.({ data: JSON.stringify({ type: "auth_required" }) }),
  );
  return s;
}

function start(
  t: TestContext,
  overrides: Partial<ConnectionHost> = {},
  { saved, mounted }: { saved?: string; mounted?: string } = {},
) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  workspace.isTrusted = true;
  workspace.workspaceFolders = [{ uri: { scheme: "file" } }];
  workspace.fs = {
    readFile: async () => new TextEncoder().encode(JSON.stringify(contract)),
  };

  const errors: { message: string; actions: string[] }[] = [];
  let answer: ((title?: string) => void) | undefined;
  window.showErrorMessage = (message: string, ...items: MessageItem[]) => {
    errors.push({ message, actions: items.map(({ title }) => title) });
    return new Promise((resolve) => {
      answer = (title) => resolve(items.find((item) => item.title === title));
    });
  };

  const notices: { title: string; open: boolean; cancel: () => void }[] = [];
  window.withProgress = async (
    { title }: { title: string },
    work: (progress: object, token: object) => Promise<void>,
  ) => {
    const notice = { title, open: true, cancel() {} };
    notices.push(notice);
    await work(
      {},
      {
        onCancellationRequested(listener: () => void) {
          notice.cancel = listener;
        },
      },
    );
    notice.open = false;
  };

  const calls: string[] = [];
  const sockets: any[] = [];
  const written: string[] = [];
  const controller = connectionController(
    {
      extension: { packageJSON: { version: "1.2.3" } },
      extensionUri: {},
      subscriptions: [],
      globalState: fakeMemento(),
      workspaceState: {
        get: () => saved,
        update: (_: string, value: string) => written.push(value),
      },
    } as unknown as ExtensionContext,
    {
      desktop: true,
      socket() {
        const opened = socket();
        sockets.push(opened);
        return opened;
      },
      pick: async () => ({ home }),
      async signIn({ home: address }) {
        calls.push("sign in " + address);
        return { token: "token", watch: async () => ({ dispose() {} }) };
      },
      async refresh(address) {
        calls.push("refresh " + address);
        return "token";
      },
      async probe(address) {
        calls.push("look " + address);
        return "upgraded";
      },
      ...overrides,
    },
    mounted ? { home: mounted, root: {} as Uri } : undefined,
    () => {},
  );
  controller.start();
  return {
    controller,
    calls,
    errors,
    notices,
    sockets,
    written,
    answer: (title?: string) => answer?.(title),
  };
}

test("look whether the home answers before anybody signs in", async (t) => {
  const h = start(t);
  const remote = await h.controller.select({ home });
  assert.equal(remote?.home, home);
  assert.deepEqual(h.calls, ["look " + home, "sign in " + home]);
  assert.equal(h.errors.length, 0);
  assert.equal(h.notices.length, 0);
});

test("nobody there says so without a browser, and Try Again connects", async (t) => {
  let answers = false;
  const h = start(t, {
    async probe() {
      if (!answers) throw gone;
      return "upgraded";
    },
    askAddress: async () => undefined,
  });
  assert.equal(await h.controller.select({ home }), undefined);
  await flush();
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.errors, [
    {
      message:
        "No answer from homeassistant.local:8123. Is it on, and are you on the same network?",
      actions: ["Try Again", "Change Address…"],
    },
  ]);

  answers = true;
  h.answer("Try Again");
  await flush();
  assert.equal(h.controller.session.current?.home, home);
  assert.deepEqual(h.calls, ["sign in " + home]);
});

test("Change Address starts with the address that did not answer", async (t) => {
  const other = "http://192.168.1.10:8123/" as Address;
  const asked: string[] = [];
  const again: unknown[] = [];
  const h = start(t, {
    async probe() {
      throw gone;
    },
    async askAddress(address = "") {
      asked.push(address);
      return asked.length === 1 ? undefined : other;
    },
  });
  for (let round = 0; round < 2; round++) {
    await h.controller.select(
      { home },
      { again: (value) => again.push(value) },
    );
    await flush();
    h.answer("Change Address…");
    await flush();
  }
  assert.deepEqual(asked, [home, home]);
  // Without a new address there is nothing to connect to.
  assert.deepEqual(again, [{ home: other, only: other }]);
});

test("an ignored message leaves connecting to another home alone", async (t) => {
  const other = "https://other.example/";
  const h = start(t, {
    async probe(address) {
      if (address === home) throw gone;
      return "upgraded";
    },
  });
  await h.controller.select({ home });
  await flush();
  assert.equal(h.errors.length, 1);
  assert.equal((await h.controller.select({ home: other }))?.home, other);
});

test("no browser opens when something is in the way", async (t) => {
  const h = start(t, {
    probe: async () => "guarded",
    askAddress: async () => undefined,
  });
  await h.controller.select({ home });
  await flush();
  assert.deepEqual(h.calls, []);
  assert.match(h.errors[0].message, /^Something in front of Home Assistant/);
  assert.deepEqual(h.errors[0].actions, ["Try Again", "Change Address…"]);
});

test("what gets Spook past it is one button away, and then it tries again", async (t) => {
  let inTheWay = true;
  const asked: string[] = [];
  const h = start(t, {
    async probe() {
      return inTheWay ? "guarded" : "upgraded";
    },
    askAddress: async () => undefined,
    async getPast(way, address) {
      asked.push(way + " " + address);
      // The first time, the person closes it without anything new.
      inTheWay = asked.length === 1;
      return !inTheWay;
    },
  });
  const secure = "https://home.example/";
  await h.controller.select({ home: secure });
  await flush();
  assert.deepEqual(h.errors[0].actions, [
    "Try Again",
    "Custom Headers…",
    "Client Certificate…",
    "Change Address…",
  ]);
  h.answer("Client Certificate…");
  await flush();
  assert.equal(h.errors.length, 1);

  await h.controller.select({ home: secure });
  await flush();
  h.answer("Custom Headers…");
  await flush();
  assert.deepEqual(asked, ["certificate " + secure, "headers " + secure]);
  assert.equal(h.controller.session.current?.home, secure);

  // Others can read what goes over plain HTTP.
  inTheWay = true;
  await h.controller.select({ home });
  await flush();
  assert.deepEqual(h.errors.at(-1)?.actions, ["Try Again", "Change Address…"]);
});

test("a certificate that expired offers another one, and keeps the sign-in", async (t) => {
  const secure = "https://home.example/" as Address;
  const past = { address: secure, ways: ["certificate" as const] };
  const expired = new HomeProblem("expired_certificate", "It expired", past);
  const warnings: string[][] = [];
  window.showWarningMessage = async (...given: string[]) => {
    warnings.push(given);
    return given[1];
  };
  let old = true;
  const asked: string[] = [];
  const h = start(
    t,
    {
      async refresh() {
        if (old) throw expired;
        return "token";
      },
      async getPast(way) {
        asked.push(way);
        old = false;
        return true;
      },
    },
    { saved: secure },
  );
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(warnings, [["It expired", "Client Certificate…"]]);
  assert.deepEqual(asked, ["certificate"]);
  assert.equal(h.controller.session.current?.home, secure);
});

test("a home that belongs to a folder keeps its address", async (t) => {
  const probe = async () => {
    throw gone;
  };
  const askAddress = async () => assert.fail("asked for another address");
  const linked = start(t, { probe, askAddress });
  await linked.controller.linked(home);
  await flush();
  assert.deepEqual(linked.errors[0].actions, ["Try Again"]);
  t.mock.timers.reset();

  const mounted = start(
    t,
    { probe, askAddress },
    { mounted: "https://home.example/", saved: "" },
  );
  await mounted.controller.select();
  await flush();
  assert.deepEqual(mounted.errors[0].actions, ["Try Again"]);
});

test("only a certain silence stops the sign-in", async (t) => {
  let failure: Error | undefined;
  const h = start(t, {
    async probe() {
      if (failure) throw failure;
      return "refused";
    },
  });
  for (const error of [
    undefined,
    Object.assign(new Error("private"), { code: "ECONNRESET" }),
    new Error("private"),
  ]) {
    failure = error;
    await h.controller.select({ home });
  }
  assert.equal(h.calls.length, 3);
  assert.equal(h.errors.length, 0);

  failure = Object.assign(new Error("private"), { code: "CERT_HAS_EXPIRED" });
  await h.controller.select({ home });
  await flush();
  assert.equal(h.calls.length, 3);
  assert.match(h.errors[0].message, /certificate/);
  assert.doesNotMatch(h.errors[0].message, /private/);
});

test("connecting says so after 400 ms, not sooner, and can be cancelled", async (t) => {
  let respond!: (value: "upgraded") => void;
  const h = start(t, {
    probe: () =>
      new Promise((resolve) => {
        respond = resolve;
      }),
  });
  const pending = h.controller.select({ home, name: "My Home" });
  await flush();
  t.mock.timers.tick(399);
  assert.equal(h.notices.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(
    h.notices.map(({ title }) => title),
    ["Connecting to My Home…"],
  );
  respond("upgraded");
  assert.ok(await pending);
  await flush();
  assert.equal(h.notices[0].open, false);

  const cancelled = h.controller.select({ home });
  await flush();
  t.mock.timers.tick(400);
  h.notices[1].cancel();
  respond("upgraded");
  assert.equal(await cancelled, undefined);
  await flush();
  assert.equal(h.notices[1].open, false);
  assert.equal(h.calls.length, 1);
  assert.equal(h.errors.length, 0);
});

test("a cancelled sign-in stays silent and shows no notice next to the browser", async (t) => {
  let finish!: () => void;
  const h = start(t, {
    async signIn(_home, _signal, _stage, notice) {
      notice?.hide();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return undefined;
    },
  });
  const pending = h.controller.select({ home });
  await flush();
  t.mock.timers.tick(5000);
  assert.equal(h.notices.length, 0);
  finish();
  assert.equal(await pending, undefined);
  assert.equal(h.errors.length, 0);
});

test("nothing offers to start over once Spook is being set up", async (t) => {
  let opened = 0;
  let offered = 0;
  window.showInformationMessage = async (
    _message: string,
    ...items: MessageItem[]
  ) => {
    offered++;
    return items.find(({ title }) => title === "Retry Connection");
  };
  const h = start(t, {
    socket() {
      const s = socket(++opened === 1);
      // Home Assistant restarts after an install.
      if (opened === 2) s.send = () => queueMicrotask(() => s.onclose?.());
      return s;
    },
  });
  await h.controller.select({ home });
  await flush();
  assert.equal(offered, 1);
  assert.equal(opened, 2);
  assert.equal(h.errors.length, 1);
  assert.deepEqual(h.errors[0].actions, []);
});

const allowed = {
  mayResume: async () => true,
} satisfies Partial<ConnectionHost>;

test("plain HTTP that somebody allowed for good resumes at startup and after a drop", async (t) => {
  const h = start(t, allowed, { saved: home });
  await h.controller.startup();
  assert.equal(h.controller.session.current?.home, home);
  assert.deepEqual(h.calls, ["refresh " + home]);

  h.sockets[0].onclose();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(h.sockets.length, 2);
  assert.equal(h.controller.session.current?.home, home);

  // Signing out takes the choice along with the sign-in.
  void h.controller.disconnect(home);
  assert.equal(h.written.at(-1), "");
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(h.sockets.length, 2);
});

test("a first connection remembers the home only when plain HTTP is allowed for good", async (t) => {
  for (const [allows, kept] of [
    [true, home],
    [false, ""],
  ] as const) {
    const h = start(t, { mayResume: async () => allows });
    await h.controller.select({ home });
    assert.equal(h.written.at(-1), kept);
    h.sockets[0].onclose();
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(h.sockets.length, allows ? 2 : 1);
    void h.controller.disconnect(home);
    t.mock.timers.reset();
  }
});

test("without that choice a plain HTTP home never connects by itself", async (t) => {
  for (const mayResume of [
    async () => false,
    async () => {
      throw new Error("The keychain is locked");
    },
  ]) {
    const h = start(t, { mayResume }, { saved: home });
    await h.controller.startup();
    await flush();
    assert.deepEqual(h.calls, []);
    assert.equal(h.errors.length, 0);
    t.mock.timers.reset();
  }

  // A folder of such a home asks, as it always did.
  const h = start(t, { mayResume: async () => false }, { mounted: home });
  await h.controller.startup();
  assert.deepEqual(h.calls, ["look " + home, "sign in " + home]);
});

test("choosing a home while the saved choice is read wins", async (t) => {
  let known!: (value: boolean) => void;
  const other = "https://other.example/";
  const h = start(
    t,
    {
      mayResume: () =>
        new Promise((resolve) => {
          known = resolve;
        }),
    },
    { saved: home },
  );
  const remote: Remote | undefined = await h.controller.select({ home: other });
  known(true);
  await flush();
  assert.equal(h.controller.session.current, remote);
  assert.deepEqual(h.calls, ["look " + other, "sign in " + other]);
});
