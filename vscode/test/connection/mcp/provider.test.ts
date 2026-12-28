import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { Address } from "../../../src/connection/home.ts";
import { type Remote, Session } from "../../../src/connection/session.ts";
import { desktopMcp } from "../../../src/desktop/mcp-proxy.ts";
import { sessionWatch } from "../../../src/desktop/session-watch.ts";
import { proofFrom } from "../../desktop/street.ts";
import { fakeDocument } from "../../document.ts";
import { fakeRemote } from "../../home.ts";
import { env, lm, mcpProviderId, registerMcp, workspace } from "./mcp-host.ts";

const studio = "https://studio-code-server.invalid/";
const supervisor = "http://supervisor/core/" as Address;

type Definition = {
  label: string;
  uri: { toString(): string };
  headers?: Record<string, string>;
  version?: string;
};
type Provider = {
  onDidChangeMcpServerDefinitions(listener: () => void): { dispose(): void };
  provideMcpServerDefinitions(): Promise<Definition[]>;
  resolveMcpServerDefinition(
    server: Definition,
  ): Promise<Definition | undefined>;
};

function remote(home: string, name = "Home", homeassistant = "2026.12.1") {
  return fakeRemote({
    home,
    name,
    client: { homeassistant, result: { version: "1.0.0" } },
  });
}

function host({
  proxy = undefined as typeof desktopMcp.start | undefined,
  takes = undefined as typeof desktopMcp.takes | undefined,
  desktop = false,
  browserUrl = "",
  // What the browser says about something on this computer.
  page = "",
  supported = true,
  trusted = true,
  enabled = true,
  files = {} as Record<string, string>,
  servers = undefined as unknown,
} = {}) {
  const reads: string[] = [];
  const registered: string[] = [];
  const configuration = new Set<() => void>();
  const trust = new Set<() => void>();
  const settings = { enabled, servers };
  let provider!: Provider;
  const subscriptions: { dispose(): void }[] = [];

  lm.registerMcpServerDefinitionProvider = supported
    ? (id: string, given: Provider) => {
        registered.push(id);
        provider = given;
        return { dispose: () => registered.push("disposed") };
      }
    : undefined;
  env.asExternalUri = async () => page;
  workspace.isTrusted = trusted;
  workspace.workspaceFolders = [{ uri: { path: "/project" } }];
  workspace.getConfiguration = (section: string) => ({
    get: (key: string, fallback?: unknown) =>
      (section === "spook.studio" && key === "browserUrl"
        ? browserUrl
        : section === "spook.mcp" && key === "enabled"
          ? settings.enabled
          : section === "mcp" && key === "servers"
            ? settings.servers
            : undefined) ?? fallback,
  });
  workspace.onDidChangeConfiguration = (listener: (event: unknown) => void) => {
    const call = () =>
      listener({
        affectsConfiguration: (key: string) => key === "spook.mcp.enabled",
      });
    configuration.add(call);
    return { dispose: () => configuration.delete(call) };
  };
  workspace.onDidGrantWorkspaceTrust = (listener: () => void) => {
    trust.add(listener);
    return { dispose: () => trust.delete(listener) };
  };
  const events = new Map<string, () => void>();
  const on = (kind: string) => (listener: () => void) => {
    events.set(kind, listener);
    return { dispose: () => events.delete(kind) };
  };
  workspace.onDidChangeWorkspaceFolders = on("folders");
  workspace.createFileSystemWatcher = (pattern: string) => {
    assert.equal(pattern, "**/.vscode/mcp.json");
    return {
      onDidCreate: on("create"),
      onDidChange: on("change"),
      onDidDelete: on("delete"),
      dispose() {},
    };
  };
  workspace.fs = {
    async readFile(uri: { path: string }) {
      reads.push(uri.path);
      const text = files[uri.path];
      if (text === undefined) throw new Error("missing");
      return new TextEncoder().encode(text);
    },
  };

  let current: Remote | undefined;
  const context = { subscriptions } as unknown as ExtensionContext;
  const { update, status } = registerMcp(
    context,
    () => current,
    desktop
      ? desktopMcp
      : proxy
        ? {
            ...desktopMcp,
            start: proxy,
            ready: () => true,
            takes: takes ?? desktopMcp.takes,
            first: (remote) =>
              remote.home === studio ? supervisor : desktopMcp.first(remote),
          }
        : undefined,
  );
  const changes: number[] = [];
  provider?.onDidChangeMcpServerDefinitions(() => changes.push(changes.length));

  return {
    status,
    events,
    reads,
    registered,
    changes,
    settings,
    update,
    provider: () => provider,
    definitions: () => provider.provideMcpServerDefinitions(),
    connect(next?: Remote) {
      current = next;
      update(next);
    },
    setEnabled(value: boolean) {
      settings.enabled = value;
      for (const call of configuration) call();
    },
    grantTrust() {
      workspace.isTrusted = true;
      for (const listener of trust) listener();
    },
    dispose() {
      for (const item of subscriptions) item.dispose();
    },
  };
}

test("register one provider and offer nothing before a home connects", async () => {
  const mcp = host();

  assert.deepEqual(mcp.registered, [mcpProviderId]);
  assert.deepEqual(await mcp.definitions(), []);
});

test("offer the endpoint of the connected home, without credentials", async () => {
  const mcp = host();

  mcp.connect(remote("https://home.example.org/", "Villa"));
  const [definition, ...others] = await mcp.definitions();
  await setImmediate();

  assert.equal(others.length, 0);
  assert.equal(definition.label, "Home Assistant: Villa");
  assert.equal(definition.uri.toString(), "https://home.example.org/api/mcp");
  assert.equal(definition.headers, undefined);
  assert.equal(definition.version, "2026.12.1+1.0.0");
  assert.equal(mcp.changes.length, 1);
});

test("clear on disconnect, replace on switch and ignore repeats", async () => {
  const mcp = host();
  const villa = remote("https://villa.example.org");
  const cabin = remote("https://cabin.example.org");

  mcp.connect(villa);
  mcp.connect(villa);
  assert.equal(mcp.changes.length, 1);

  mcp.connect(cabin);
  const switched = await mcp.definitions();
  assert.deepEqual(
    switched.map((definition) => definition.uri.toString()),
    ["https://cabin.example.org/api/mcp"],
  );
  assert.equal(mcp.changes.length, 2);

  mcp.connect(undefined);
  assert.deepEqual(await mcp.definitions(), []);
  await setImmediate();
  assert.equal(mcp.changes.length, 3);
});

test("offer nothing for addresses an agent should not use", async () => {
  for (const [home, version] of [
    ["https://studio-code-server.invalid/", "2026.12.1"],
    ["http://supervisor/core", "2026.12.1"],
    ["http://homeassistant:8123", "2026.12.1"],
    ["http://192.168.1.10:8123", "2026.12.1"],
    ["https://home.example.org", "2026.12.0"],
  ]) {
    const mcp = host();
    mcp.connect(remote(home, "Home", version));
    assert.deepEqual(await mcp.definitions(), [], home);
    await setImmediate();
  }

  const loopback = host();
  loopback.connect(remote("http://localhost:8123"));
  assert.equal((await loopback.definitions()).length, 1);
});

test("wait for workspace trust", async () => {
  const mcp = host({ trusted: false });

  mcp.connect(remote("https://home.example.org"));
  assert.deepEqual(await mcp.definitions(), []);

  mcp.grantTrust();
  assert.equal((await mcp.definitions()).length, 1);
  await setImmediate();
  assert.equal(mcp.changes.length, 2);
});

test("follow the setting while connected", async () => {
  const mcp = host({ enabled: false });
  mcp.connect(remote("https://home.example.org"));
  assert.deepEqual(await mcp.definitions(), []);

  mcp.setEnabled(true);
  assert.equal((await mcp.definitions()).length, 1);

  mcp.setEnabled(false);
  assert.deepEqual(await mcp.definitions(), []);
  await setImmediate();
});

test("MCP discovery and startup leave workspace secrets out of the agent definition", async () => {
  const sentinel = "PRIVATE_WORKSPACE_SENTINEL";
  const config = "/project/.vscode/mcp.json";
  const mcp = host({
    files: {
      "/project/secrets.yaml": `alarm_code: ${sentinel}\n`,
      [config]: JSON.stringify({
        servers: {
          other: {
            type: "http",
            url: "https://other.example.org/mcp",
            headers: { Authorization: `Bearer ${sentinel}` },
          },
        },
      }),
    },
  });
  mcp.connect(remote("https://home.example.org"));
  const offered = await mcp.definitions();
  assert.equal(offered.length, 1);
  assert.ok(!JSON.stringify(offered).includes(sentinel));
  const resolved = await mcp.provider().resolveMcpServerDefinition(offered[0]);
  assert.ok(resolved);
  assert.equal(resolved.uri.toString(), "https://home.example.org/api/mcp");
  assert.equal(resolved.headers, undefined);
  assert.deepEqual(new Set(mcp.reads), new Set([config]));
  assert.ok(!JSON.stringify(resolved).includes(sentinel));
  mcp.dispose();
});

test("enabling MCP with an unsaved secrets.yaml tab publishes only the server address and metadata", async (t) => {
  const mcp = host();
  const previous = workspace.textDocuments;
  t.after(() => {
    workspace.textDocuments = previous;
    mcp.dispose();
  });
  const sentinel = "UNSAVED_ALARM_CODE_SENTINEL";
  let reads = 0;
  workspace.textDocuments = [
    fakeDocument(
      () => {
        reads++;
        return `alarm_code: ${sentinel}\n`;
      },
      { uri: { scheme: "file", path: "/project/secrets.yaml" }, isDirty: true },
    ),
  ];

  const home = remote("https://home.example.org");
  home.mcpServer = false;
  let notify!: (event: unknown) => void;
  const subscriptions: unknown[] = [];
  home.client.subscribe = async (type, fields, listener) => {
    subscriptions.push({ type, fields });
    notify = listener;
    return () => {};
  };
  mcp.connect(home);
  assert.deepEqual(await mcp.definitions(), []);
  notify([{ type: "added", entry: { domain: "mcp_server", state: "loaded" } }]);
  assert.equal(home.mcpServer, true);
  const [offered] = await mcp.definitions();
  const resolved = await mcp.provider().resolveMcpServerDefinition(offered);
  assert.ok(resolved);
  assert.equal(resolved.uri.toString(), "https://home.example.org/api/mcp");
  assert.deepEqual(subscriptions, [
    { type: "config_entries/subscribe", fields: { type_filter: ["service"] } },
  ]);
  assert.equal(reads, 0);
  assert.ok(!JSON.stringify([offered, resolved]).includes(sentinel));
});

test("leave a server that is already configured by hand", async () => {
  const endpoint = "https://home.example.org/api/mcp";
  const byFile = host({
    files: {
      "/project/.vscode/mcp.json": `{ // mine\n "servers": { "ha": { "url": "${endpoint}" } } }`,
    },
  });
  byFile.connect(remote("https://home.example.org"));
  assert.deepEqual(await byFile.definitions(), []);

  const bySetting = host({ servers: { ha: { url: endpoint + "/" } } });
  bySetting.connect(remote("https://home.example.org"));
  assert.deepEqual(await bySetting.definitions(), []);

  const unrelated = host({
    files: {
      "/project/.vscode/mcp.json":
        '{"servers":{"x":{"url":"https://other.example.org/mcp"}}}',
    },
    servers: "not even an object",
  });
  unrelated.connect(remote("https://home.example.org"));
  assert.equal((await unrelated.definitions()).length, 1);
});

test("do nothing where the editor has no MCP support", async () => {
  const mcp = host({ supported: false });

  mcp.connect(remote("https://home.example.org"));
  mcp.connect(undefined);
  await setImmediate();
  assert.deepEqual(mcp.registered, []);
});

test("refuse to start a server for a connection that moved on", async () => {
  const mcp = host();
  const villa = remote("https://villa.example.org");
  mcp.connect(villa);
  const [definition] = await mcp.definitions();
  const provider = mcp.provider();

  assert.equal(
    await provider.resolveMcpServerDefinition(definition),
    definition,
  );

  mcp.setEnabled(false);
  assert.equal(
    await provider.resolveMcpServerDefinition(definition),
    undefined,
  );

  mcp.setEnabled(true);
  mcp.connect(remote("https://cabin.example.org"));
  assert.equal(
    await provider.resolveMcpServerDefinition(definition),
    undefined,
  );

  // The session moved on without telling us yet.
  mcp.update(villa);
  mcp.connect(undefined);
  assert.equal(
    await provider.resolveMcpServerDefinition(definition),
    undefined,
  );
});

test("stop offering on dispose", async () => {
  const mcp = host();
  mcp.connect(remote("https://home.example.org"));
  assert.equal((await mcp.definitions()).length, 1);

  mcp.dispose();
  assert.ok(mcp.registered.includes("disposed"));

  const count = mcp.changes.length;
  mcp.update(remote("https://cabin.example.org"));
  assert.equal(mcp.changes.length, count);
});

test("do not offer an endpoint when this home has no MCP server", async () => {
  const mcp = host();
  mcp.connect({ ...remote("https://home.example.org/"), mcpServer: false });
  assert.deepEqual(await mcp.definitions(), []);
  mcp.connect({ ...remote("https://home.example.org/"), mcpServer: true });
  assert.equal((await mcp.definitions()).length, 1);
});

const local = {
  url: "http://127.0.0.1:12345/api/mcp",
  authorization: "Bearer local-only",
};
const session = "api/hassio_ingress/" + "s".repeat(43) + "/proxy/8123/";

test("in Studio, Copilot goes through Spook, whatever address Studio is open on", async (t) => {
  for (const options of [
    {},
    { page: "http://homeassistant.local:8123/" + session },
    { page: "http://127.0.0.1:8123/" + session },
    // The app on a port of its own.
    { page: "https://studio.example.org/proxy/8123/" },
    { browserUrl: "https://studio.example.org/home/" },
    { browserUrl: "https://studio.example.org/" + session },
  ]) {
    const mcp = host({ ...options, proxy: async () => local });
    t.after(() => mcp.dispose());
    mcp.connect(remote(studio));
    const name = JSON.stringify(options);
    assert.equal(await mcp.status(), "offered", name);
    const [server] = await mcp.definitions();
    assert.equal(server.uri.toString(), local.url, name);
    assert.equal(server.headers?.Authorization, local.authorization, name);
  }
});

test("a server somebody added by hand in Studio is not offered twice", async () => {
  const urls = ["http://10.0.0.8:8123", "https://home.example.org"];
  for (const [options, url] of [
    [{ page: "http://10.0.0.1:8123/" + session }, "http://10.0.0.1:8123/"],
    [{ browserUrl: "http://10.0.0.1:8123/" }, "http://10.0.0.1:8123/"],
    // Studio is open on another address than the one in the settings.
    [
      {
        browserUrl: "https://home.example.org/",
        page: "http://10.0.0.1:8123/" + session,
      },
      "http://10.0.0.1:8123/",
    ],
    // Studio on a port of its own does not say where the home is.
    [{}, "http://10.0.0.8:8123/"],
    [{}, "https://home.example.org/"],
    [{}, "http://homeassistant.local:8123/"],
    [{}, "https://homeassistant.local:8123/"],
    [{}, "http://homeassistant:8123/"],
    [{}, "https://homeassistant:8123/"],
    [{}, "http://supervisor/core/"],
  ] as const) {
    const mcp = host({
      ...options,
      servers: { home: { url: url + "api/mcp" } },
      proxy: async () => assert.fail(),
    });
    mcp.connect({ ...remote(studio), urls });
    assert.equal(await mcp.status(), "duplicate", url);
    assert.deepEqual(await mcp.definitions(), [], url);
    mcp.dispose();
  }
});

test("a server of another home, added by hand in Studio, does not count", async () => {
  const mcp = host({
    servers: { cabin: { url: "https://cabin.example.org/api/mcp" } },
    proxy: async () => local,
  });
  mcp.connect({ ...remote(studio), urls: ["https://home.example.org"] });
  assert.equal(await mcp.status(), "offered");
  assert.equal((await mcp.definitions()).length, 1);
  mcp.dispose();
});

test("Studio needs a Home Assistant that is new enough for its MCP server", async () => {
  const mcp = host({ proxy: async () => assert.fail() });
  mcp.connect(remote(studio, "Home", "2026.11.0"));
  assert.equal(await mcp.status(), "outdated");
  assert.deepEqual(await mcp.definitions(), []);
  mcp.dispose();
});

test("another home that is open in Studio does not go through the app", async () => {
  const mcp = host({
    proxy: async () => assert.fail(),
    takes: ({ home }) => home === studio,
  });
  mcp.connect(remote("https://cabin.example.org/"));
  const [server] = await mcp.definitions();
  assert.equal(server.uri.toString(), "https://cabin.example.org/api/mcp");
  assert.equal(server.headers, undefined);
  mcp.connect(remote("http://10.0.0.1:8123/"));
  assert.equal(await mcp.status(), "insecure");
  mcp.dispose();
});

test("discover setup, disable and removal without reconnecting or leaking changes across homes", async () => {
  const mcp = host();
  let send!: (event: unknown) => void;
  let stopped = 0;
  const home = remote("https://home.example.org");
  home.mcpServer = false;
  home.client.subscribe = async (type, fields, listener) => {
    assert.equal(type, "config_entries/subscribe");
    assert.deepEqual(fields, { type_filter: ["service"] });
    send = listener;
    return () => stopped++;
  };
  mcp.connect(home);
  assert.equal(await mcp.status(), "missing");
  const entry = { domain: "mcp_server", state: "loaded" };
  send([{ type: null, entry: { domain: "other", state: "loaded" } }]);
  assert.deepEqual(await mcp.definitions(), []);
  send([{ type: "added", entry }]);
  const [first] = await mcp.definitions();
  assert.equal(first.uri.toString(), "https://home.example.org/api/mcp");
  assert.equal(await mcp.status(), "offered");
  send([{ type: "updated", entry: { ...entry, disabled_by: "user" } }]);
  assert.equal(await mcp.status(), "inactive");
  assert.equal(
    await mcp.provider().resolveMcpServerDefinition(first),
    undefined,
  );
  send([{ type: "updated", entry }]);
  assert.equal((await mcp.definitions()).length, 1);
  send([{ type: "removed", entry }]);
  assert.equal(await mcp.status(), "missing");
  mcp.connect({ ...remote("https://other.example.org"), mcpServer: false });
  assert.equal(stopped, 1);
  send([{ type: "added", entry }]);
  assert.deepEqual(await mcp.definitions(), []);
});

test("explain opt-out, trust, server and URL prerequisites separately", async () => {
  for (const [options, url, status] of [
    [{ enabled: false }, "https://example.org", "disabled"],
    [{ supported: false }, "https://example.org", "unsupported"],
    [{ trusted: false }, "https://example.org", "untrusted"],
    [{}, "http://10.0.0.1:8123", "insecure"],
    [
      { servers: { home: { url: "https://example.org/api/mcp" } } },
      "https://example.org",
      "duplicate",
    ],
  ] as const) {
    const mcp = host(options);
    const target = remote(url);
    let subscribed = false;
    target.client.subscribe = async () => {
      subscribed = true;
      return () => {};
    };
    mcp.connect(target);
    assert.equal(await mcp.status(), status);
    if (["unsupported", "disabled", "untrusted"].includes(status))
      assert.equal(subscribed, false);
    mcp.dispose();
  }
});

test("desktop discovery works without resolve and reuses the proxy until disconnect", async (t) => {
  let launches = 0;
  let lifetime!: AbortSignal;
  const mcp = host({
    proxy: async (_, signal) => {
      lifetime = signal;
      launches++;
      return {
        url: "http://127.0.0.1:12345/api/mcp",
        authorization: "Bearer local-only",
      };
    },
  });
  t.after(() => mcp.dispose());
  mcp.connect(remote("https://home.example/"));
  const [original] = await mcp.definitions();
  assert.equal(launches, 1);
  const start = (server: Definition) =>
    mcp.provider().resolveMcpServerDefinition(server);
  assert.equal(await start({ ...original }), undefined);
  const result = await start(original);
  assert.equal(result?.headers?.Authorization, "Bearer local-only");
  assert.equal(result?.uri.toString(), "http://127.0.0.1:12345/api/mcp");
  assert.equal(original.headers?.Authorization, "Bearer local-only");
  assert.equal(original.uri.toString(), "http://127.0.0.1:12345/api/mcp");
  assert.equal(original, result);
  await start(original);
  assert.equal(launches, 1);
  assert.equal(lifetime.aborted, false);
  mcp.connect(undefined);
  assert.equal(lifetime.aborted, true);
});

test("on a computer, a home on plain HTTP is offered through Spook", async (t) => {
  const mcp = host({
    proxy: async () => ({
      url: "http://127.0.0.1:12345/api/mcp",
      authorization: "Bearer local-only",
    }),
  });
  t.after(() => mcp.dispose());
  mcp.connect(remote("http://192.168.1.10:8123/"));
  assert.equal(await mcp.status(), "offered");
  const [server] = await mcp.definitions();
  assert.equal(server.uri.toString(), "http://127.0.0.1:12345/api/mcp");
});

test("desktop rejects late authorization after account replacement, opt-out or disconnect", async () => {
  for (const mode of ["replace", "disable", "disconnect"]) {
    let enter!: (signal: AbortSignal) => void;
    let finish!: () => void;
    const entered = new Promise<AbortSignal>((resolve) => {
      enter = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const mcp = host({
      proxy: async (_, signal) => {
        enter(signal);
        await pending;
        return { url: "http://127.0.0.1:12345/api/mcp", authorization: "late" };
      },
    });
    mcp.connect(remote("https://home.example/"));
    const result = mcp.definitions();
    const signal = await entered;
    if (mode === "disable") mcp.setEnabled(false);
    else
      mcp.connect(
        mode === "replace" ? remote("https://home.example/") : undefined,
      );
    assert.ok(signal.aborted);
    finish();
    assert.deepEqual(await result, []);
    mcp.dispose();
  }
});
test("workspace MCP file and folder changes keep status and published definitions in sync", async () => {
  const path = "/project/.vscode/mcp.json";
  const duplicate = JSON.stringify({
    servers: { home: { url: "https://home.example.org/api/mcp" } },
  });
  const files: Record<string, string> = {
    "/other/.vscode/mcp.json": duplicate,
  };
  let lifetime!: AbortSignal;
  const mcp = host({
    files,
    proxy: async (_, signal) => {
      lifetime = signal;
      return { url: "http://127.0.0.1:12345/api/mcp", authorization: "local" };
    },
  });
  mcp.connect(remote("https://home.example.org/"));
  const [original] = await mcp.definitions();
  await mcp.provider().resolveMcpServerDefinition(original);
  async function check(event: string, offered: boolean) {
    mcp.events.get(event)!();
    assert.equal(await mcp.status(), offered ? "offered" : "duplicate");
    assert.equal((await mcp.definitions()).length, offered ? 1 : 0);
  }
  files[path] = duplicate;
  await check("create", false);
  assert.equal(lifetime.aborted, true);
  files[path] = "{}";
  await check("change", true);
  files[path] = duplicate;
  await check("change", false);
  delete files[path];
  await check("delete", true);
  workspace.workspaceFolders.push({ uri: { path: "/other" } });
  await check("folders", false);
  workspace.workspaceFolders.pop();
  await check("folders", true);
  mcp.dispose();
  assert.equal(mcp.events.size, 0);
});

test("desktop editing stays available while a new login is saved, MCP waits for verification", async (t) => {
  const mcp = host({ desktop: true });
  const session = new Session(mcp.connect);
  const target = remote("https://home.example.org/");
  target.client.close = () => {};
  t.after(() => {
    void session.disconnect();
    mcp.dispose();
  });
  await session.switchTo(async () => target);
  assert.equal(session.current, target);
  assert.equal(await mcp.status(), "signin");
  assert.deepEqual(await mcp.definitions(), []);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const watch = sessionWatch(
    { onDidChange: () => ({ dispose() {} }) },
    {
      get: async () => {
        await pending;
        return { home: target.home, clientId: "editor", refreshToken: "saved" };
      },
    },
    target.home,
    "saved",
  );
  const saving = session.watchSaved(target, watch);
  assert.deepEqual(await mcp.definitions(), []);
  finish();
  await saving;
  assert.equal(await mcp.status(), "offered");
  assert.equal((await mcp.definitions()).length, 1);
});

test("MCP workspace events cannot bypass the account switch pause or republish after disposal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const mcp = host({
    proxy: async () => ({
      url: "http://127.0.0.1:12345/api/mcp",
      authorization: "local",
    }),
  });
  const connect = () => mcp.connect(remote("https://home.example.org/"));
  connect();
  assert.equal((await mcp.definitions()).length, 1);
  connect();
  mcp.events.get("change")!();
  mcp.events.get("folders")!();
  mcp.setEnabled(true);
  t.mock.timers.tick(1999);
  assert.deepEqual(await mcp.definitions(), []);
  t.mock.timers.tick(1);
  assert.equal((await mcp.definitions()).length, 1);
  connect();
  mcp.dispose();
  const changes = mcp.changes.length;
  t.mock.timers.tick(2000);
  assert.equal(mcp.changes.length, changes);
});

test("desktop proxy failure never publishes the unauthenticated home", async () => {
  const mcp = host({
    proxy: async () => {
      throw new Error("listen failed");
    },
  });
  mcp.connect(remote("https://home.example/"));
  assert.deepEqual(await mcp.definitions(), []);
  assert.equal(await mcp.status(), "failed");
  mcp.dispose();
});

test("a proxy that did not start is tried again, until the home is gone", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let starts = 0;
  let broken = true;
  const mcp = host({
    proxy: async () => {
      starts++;
      if (broken) throw new Error("listen failed");
      return {
        url: "http://127.0.0.1:12345/api/mcp",
        authorization: "local",
      };
    },
  });

  mcp.connect(remote("https://home.example/"));
  assert.deepEqual(await mcp.definitions(), []);
  t.mock.timers.tick(10_000);
  assert.deepEqual(await mcp.definitions(), []);
  assert.equal(starts, 2);

  // VS Code hears about the one that did start, and it stays.
  broken = false;
  const changes = mcp.changes.length;
  t.mock.timers.tick(10_000);
  assert.equal((await mcp.definitions()).length, 1);
  assert.equal(mcp.changes.length, changes + 1);
  assert.equal(await mcp.status(), "offered");
  t.mock.timers.tick(60_000);
  assert.equal(starts, 3);

  broken = true;
  mcp.connect();
  mcp.connect(remote("https://other.example/"));
  assert.deepEqual(await mcp.definitions(), []);
  assert.equal(starts, 4);
  mcp.connect();
  t.mock.timers.tick(60_000);
  assert.equal(starts, 4);
  mcp.dispose();
});

test("Agent Host can call tools concurrently from discovery alone", async (t) => {
  let exchanges = 0;
  const calls: string[] = [];
  const home = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    if (req.url === "/api/spook/editor/proof") {
      res.end(JSON.stringify(proofFrom([saved.refreshToken], body)));
      return;
    }
    if (req.url === "/auth/token") {
      exchanges++;
      res.end(
        JSON.stringify({ access_token: "upstream-only", expires_in: 300 }),
      );
      return;
    }
    assert.equal(req.url, "/api/mcp");
    calls.push(req.headers.authorization ?? "");
    res.end("{}");
  });
  const mcp = host({ desktop: true });
  t.after(() => {
    mcp.dispose();
    home.close();
    home.closeAllConnections();
  });
  home.listen(0, "127.0.0.1");
  await once(home, "listening");
  const address = home.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port + "/";
  const target = remote(url);
  const saved = { home: url, clientId: "editor", refreshToken: "saved-only" };
  const sub = await sessionWatch(
    { onDidChange: () => ({ dispose() {} }) },
    { get: async () => saved },
    url,
    saved.refreshToken,
  )(target);
  t.after(() => sub.dispose());
  mcp.connect(target);
  const [server] = await mcp.definitions();
  assert.doesNotMatch(JSON.stringify(server), /saved-only|upstream-only/);
  assert.notEqual(server.uri.toString(), url + "api/mcp");
  const send = (headers?: Record<string, string>) =>
    fetch(server.uri.toString(), {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: "{}",
    }).then(async (response) => {
      await response.text();
      return response.status;
    });
  assert.equal(await send(), 403);
  assert.deepEqual(
    await Promise.all([
      send(server.headers),
      send(server.headers),
      send(server.headers),
    ]),
    [200, 200, 200],
  );
  assert.equal(exchanges, 1);
  assert.deepEqual(calls, Array(3).fill("Bearer upstream-only"));
});
