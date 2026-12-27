import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type {
  CancellationToken,
  ExtensionContext,
  ExtensionTerminalOptions,
} from "vscode";
import { WebSocketServer } from "ws";

import { knowSavedHomes } from "../../src/connection/home-name.ts";
import type { Remote } from "../../src/connection/session.ts";
import { terminals } from "../../src/desktop/terminal/ingress.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeRemote } from "../home.ts";

const { window, workspace } = fakeVscode({
  TerminalProfile: class {
    constructor(options: any) {
      Object.assign(this, { options });
    }
  },
});

const { registerTerminal } =
  await import("../../src/desktop/terminal/profile.ts");

const token = { isCancellationRequested: false } as CancellationToken;

function fixture(home = "https://home.example/") {
  const calls: string[] = [];
  const messages: string[] = [];
  const state = {
    approve: true,
    session: async () => ({ session: "private_cookie" }),
    info: (slug: string) => ({
      slug,
      state: "started",
      ingress_url: "/api/hassio_ingress/private_path/",
    }),
  };
  const remote = fakeRemote({
    home,
    name: "Canal House",
    supervisor: true,
    async request(command: string, { slug }: { slug: string }) {
      calls.push(command + " " + slug);
      if (command === "supervisor/ingress/info") return state.info(slug);
      assert.equal(command, "supervisor/ingress/session");
      return state.session();
    },
  });
  workspace.isTrusted = true;
  window.showInformationMessage = (message: string) => messages.push(message);
  window.showWarningMessage = async (
    message: string,
    options: unknown,
    choice: string,
  ) => {
    messages.push(JSON.stringify({ message, options }));
    if (state.approve) return choice;
  };
  window.showQuickPick = async (items: { label: string }[]) => {
    messages.push(JSON.stringify(items));
    return items[1];
  };
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  const profile = registerTerminal(context, () => remote);
  profile.refresh(remote);
  async function provide() {
    const result = await profile.provide(token);
    return result?.options as ExtensionTerminalOptions | undefined;
  }
  return { profile, remote, calls, messages, state, provide };
}

test("terminal discovery excludes stopped, mismatched and non-Ingress routes", async () => {
  const { remote, state } = fixture();
  const info = state.info;
  for (const change of [
    { state: "stopped" },
    { slug: "other" },
    { ingress_url: "https://other.invalid/" },
    { ingress_url: "/api/hassio_ingress/../" },
    { ingress_url: "/api/hassio_ingress/a%2fb/" },
  ]) {
    state.info = (slug) => ({ ...info(slug), ...change });
    assert.deepEqual(await terminals(remote), []);
  }
});

test("the only terminal can come from the beta or the edge repository", async () => {
  const h = fixture();
  const info = h.state.info;
  for (const [slug, label] of [
    ["df843657_ssh", "Advanced SSH & Web Terminal (beta)"],
    ["40817795_ssh", "Advanced SSH & Web Terminal (edge)"],
  ]) {
    h.state.info = (asked) => {
      if (asked !== slug) throw new Error("not installed");
      return info(asked);
    };
    assert.deepEqual(
      (await terminals(h.remote)).map((app) => [app.slug, app.label]),
      [[slug, label]],
    );

    assert.equal((await h.provide())?.name, "Home Assistant · Canal House");
    assert.ok(h.messages.at(-1)!.includes(label));
  }
});

test("restricted and standalone windows do not probe, declining creates no session", async () => {
  const h = fixture();
  workspace.isTrusted = false;
  assert.equal(await h.provide(), undefined);
  workspace.isTrusted = true;
  h.remote.supervisor = false;
  assert.match(await notice(h), /Home Assistant Container/);
  assert.deepEqual(h.calls, []);
  h.remote.supervisor = true;
  h.state.approve = false;
  assert.equal(await h.provide(), undefined);
  assert.deepEqual(h.calls, [
    "supervisor/ingress/info core_ssh",
    "supervisor/ingress/info a0d7b954_ssh",
    "supervisor/ingress/info df843657_ssh",
    "supervisor/ingress/info 40817795_ssh",
  ]);
  assert.doesNotMatch(JSON.stringify(h.messages), /private_/);
});

async function notice(h: ReturnType<typeof fixture>) {
  const { pty, isTransient } = (await h.provide())!;
  assert.ok(isTransient);
  let text = "";
  let closed = false;
  pty.onDidWrite((chunk) => (text += chunk));
  pty.onDidClose!(() => (closed = true));
  pty.open(undefined);
  pty.handleInput!("echo test");
  assert.doesNotMatch(text, /echo test|private_/);
  assert.equal(closed, false);
  pty.handleInput!("\r");
  assert.ok(closed);
  return text;
}

test("unavailable terminal apps give setup guidance without starting a session", async () => {
  const h = fixture();
  const info = h.state.info;
  h.state.info = (slug) => ({ ...info(slug), state: "stopped" });
  assert.match(await notice(h), /is stopped/);
  h.state.info = () => {
    throw new Error("private_error");
  };
  const help = await notice(h);
  assert.match(help, /my\.home-assistant\.io.*a0d7b954_ssh/);
  assert.match(help, /check your access/);
  assert.ok(
    h.calls.every((call) => call.startsWith("supervisor/ingress/info ")),
  );
});

test("a replacement connection invalidates a terminal before it opens", async () => {
  const h = fixture();
  const { pty } = (await h.provide())!;
  h.profile.refresh({ ...h.remote });
  let closed = false;
  pty.onDidClose!(() => (closed = true));
  pty.open(undefined);
  assert.ok(closed);
  assert.ok(
    h.calls.every((call) => call.startsWith("supervisor/ingress/info ")),
  );
});

test(
  "desktop terminal uses only Ingress, keeps app data private and ends on disconnect",
  { timeout: 5000 },
  async (t) => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    t.after(() => {
      for (const socket of server.clients) socket.terminate();
      server.close();
    });
    await once(server, "listening");
    const address = server.address();
    assert.ok(typeof address === "object" && address);
    const origin = "http://127.0.0.1:" + address.port;
    const h = fixture(origin + "/proxy/");
    const { pty, name, isTransient } = (await h.provide())!;
    assert.equal(name, "Home Assistant · Canal House");
    assert.ok(isTransient);
    const connected = once(server, "connection");
    let receive!: (value: string) => void;
    const received = new Promise<string>((resolve) => {
      receive = resolve;
    });
    let text = "";
    pty.onDidWrite((chunk) => {
      text += chunk;
      if (text.endsWith("☀")) receive(text);
    });
    let closed = 0;
    pty.onDidClose!(() => closed++);
    const dimensions = { columns: 91, rows: 24 };
    pty.open(dimensions);
    const [socket, request] = await connected;
    assert.equal(request.url, "/proxy/api/hassio_ingress/private_path/ws");
    assert.equal(request.headers.origin, origin);
    assert.equal(request.headers.cookie, "ingress_session=private_cookie");
    assert.equal(request.headers.authorization, undefined);
    assert.equal(socket.protocol, "tty");
    assert.equal(h.calls.at(-1), "supervisor/ingress/session a0d7b954_ssh");
    const [hello] = await once(socket, "message");
    assert.deepEqual(JSON.parse(hello.toString()), dimensions);
    socket.send(Buffer.from("1private_title"));
    socket.send(Buffer.from("2{}"));
    const split = Buffer.from("☀");
    socket.send(Buffer.concat([Buffer.from("0prompt "), split.subarray(0, 1)]));
    socket.send(Buffer.concat([Buffer.from("0"), split.subarray(1)]));
    assert.equal(await received, "prompt ☀");
    const input = once(socket, "message");
    pty.handleInput!("abc");
    assert.equal((await input)[0].toString(), "0abc");
    const resize = once(socket, "message");
    pty.setDimensions!({ columns: 92, rows: 33 });
    assert.equal((await resize)[0].toString(), '1{"columns":92,"rows":33}');
    const end = once(socket, "close");
    h.profile.refresh();
    await end;
    pty.close();
    assert.equal(closed, 1);
    assert.doesNotMatch(JSON.stringify(h.messages), /private_/);
  },
);

test("failed Ingress authorization closes once without leaking credentials", async () => {
  const h = fixture();
  h.state.session = async () => {
    throw new Error("private_cookie");
  };
  const { pty } = (await h.provide())!;
  const ended = new Promise<void>((resolve) => {
    pty.onDidClose!(() => resolve());
  });
  pty.open(undefined);
  await ended;
  assert.match(h.messages.at(-1)!, /disconnected/);
  assert.doesNotMatch(JSON.stringify(h.messages), /private_/);
});

test("switching homes during Ingress authorization discards the late session", async () => {
  const h = fixture();
  let resolve!: (session: { session: string }) => void;
  h.state.session = () =>
    new Promise((done) => {
      resolve = done;
    });
  const { pty } = (await h.provide())!;
  let closed = 0;
  pty.onDidClose!(() => closed++);
  pty.open(undefined);
  h.profile.refresh();
  assert.equal(closed, 1);
  resolve({ session: "private_cookie" });
  await setImmediate();
  assert.equal(closed, 1);
  assert.doesNotMatch(JSON.stringify(h.messages), /private_|disconnected/);
});

test("Container notices are local, transient and close on account replacement", async () => {
  const h = fixture();
  h.remote.supervisor = false;
  const { pty, isTransient } = (await h.provide())!;
  assert.ok(isTransient);
  let output = "";
  let closed = 0;
  pty.onDidWrite((chunk) => (output += chunk));
  pty.onDidClose!(() => closed++);
  pty.open(undefined);
  assert.match(output, /Home Assistant Container/);
  assert.doesNotMatch(output, /https?:|SSH|private_/);
  h.profile.refresh({ ...h.remote });
  pty.handleInput!("\r");
  pty.close();
  assert.equal(closed, 1);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.messages, []);
});

test("setup link contains only the fixed Advanced SSH app and repository", async () => {
  const h = fixture();
  h.state.info = () => {
    throw new Error("private_error");
  };
  const text = await notice(h);
  const urls = text.split("\r\n").filter((line) => line.startsWith("https://"));
  assert.equal(urls.length, 1);
  const url = new URL(urls[0]);
  assert.equal(
    url.origin + url.pathname,
    "https://my.home-assistant.io/redirect/supervisor_addon/",
  );
  assert.deepEqual(
    [...url.searchParams],
    [
      ["addon", "a0d7b954_ssh"],
      ["repository_url", "https://github.com/hassio-addons/repository"],
    ],
  );
  assert.doesNotMatch(text, /home\.example|Canal House|private_/);
  assert.deepEqual(h.messages, []);
});

test("cancellation during app selection and trust loss at confirmation never authorize a shell", async () => {
  const h = fixture();
  const cancel = { isCancellationRequested: false };
  window.showQuickPick = async (items: { label: string }[]) => {
    cancel.isCancellationRequested = true;
    return items[0];
  };
  assert.equal(await h.profile.provide(cancel as CancellationToken), undefined);
  assert.deepEqual(h.messages, []);
  window.showWarningMessage = async () => {
    workspace.isTrusted = false;
    return "Open Terminal";
  };
  assert.equal(await h.provide(), undefined);
  assert.ok(
    h.calls.every((call) => call.startsWith("supervisor/ingress/info ")),
  );
});

for (const mode of ["denied", "route changed", "stopped"]) {
  test(
    "open terminal closes when access changes: " + mode,
    { timeout: 5000 },
    async (t) => {
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      t.after(() => {
        for (const socket of server.clients) socket.terminate();
        server.close();
      });
      await once(server, "listening");
      const address = server.address();
      assert.ok(typeof address === "object" && address);
      const h = fixture("http://127.0.0.1:" + address.port + "/");
      t.mock.timers.enable({ apis: ["setInterval"] });
      const { pty } = (await h.provide())!;
      const connected = once(server, "connection");
      const ended = new Promise<void>((resolve) =>
        pty.onDidClose!(() => resolve()),
      );
      pty.open(undefined);
      const [socket] = await connected;
      await once(socket, "message");
      t.mock.timers.tick(30_000);
      await setImmediate();
      assert.equal(h.calls.at(-1), "supervisor/ingress/info a0d7b954_ssh");
      const checked = h.calls.length;
      assert.equal(socket.readyState, socket.OPEN);
      const info = h.state.info;
      h.state.info = (slug) => {
        if (mode === "denied") throw new Error("private_error");
        if (mode === "stopped") return { ...info(slug), state: "stopped" };
        return {
          ...info(slug),
          ingress_url: "/api/hassio_ingress/private_other/",
        };
      };
      t.mock.timers.tick(30_000);
      await ended;
      assert.equal(h.calls.at(-1), "supervisor/ingress/info a0d7b954_ssh");
      assert.equal(h.calls.length, checked + 1);
      t.mock.timers.tick(60_000);
      assert.equal(h.calls.length, checked + 1);
      assert.match(h.messages.at(-1)!, /disconnected/);
      assert.doesNotMatch(JSON.stringify(h.messages), /private_/);
    },
  );
}

test("the direct command waits for restoration and creates only an extension terminal", async () => {
  const { remote } = fixture();
  remote.supervisor = false;
  let connected: Remote | undefined;
  let resume!: () => void;
  const restoring = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const terminal = registerTerminal(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => connected,
    () => restoring,
  );
  let shown = 0;
  window.createTerminal = (options: ExtensionTerminalOptions) => {
    assert.ok(options.pty);
    assert.ok(options.isTransient);
    return {
      show: () => {
        shown++;
      },
    };
  };
  const opening = terminal.open();
  assert.equal(shown, 0);
  connected = remote;
  terminal.refresh(remote);
  resume();
  await opening;
  assert.equal(shown, 1);
  terminal.refresh();
  connected = undefined;
  await terminal.open();
  assert.equal(shown, 1);
});

test("an open terminal follows the name of the home until it closes", async () => {
  const h = fixture();
  const { pty, name } = (await h.provide())!;
  assert.equal(name, "Home Assistant · Canal House");
  // The question before it says exactly which home this is.
  assert.match(h.messages.join(), /on Canal House \(home\.example\)\?/);
  const names: string[] = [];
  pty.onDidChangeName!((next) => names.push(next));
  const { home } = h.remote;
  knowSavedHomes([{ home, chosenName: "Cabin" }]);
  assert.deepEqual(names, ["Home Assistant · Cabin"]);
  pty.close();
  knowSavedHomes([]);
  assert.equal(names.length, 1);
});
