import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import {
  commands,
  workspace,
  lm,
  registerMcp,
  mcpProviderId,
} from "./mcp-host.ts";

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
  return {
    home,
    name,
    client: { homeassistant, result: { version: "1.0.0" } },
  } as unknown as Remote;
}

function host({
  browserUrl = "",
  supported = true,
  trusted = true,
  enabled = true,
  files = {} as Record<string, string>,
  servers = undefined as unknown,
} = {}) {
  const contexts: boolean[] = [];
  const reads: string[] = [];
  const registered: string[] = [];
  const configuration = new Set<() => void>();
  const trust = new Set<() => void>();
  const settings = { enabled, servers };
  let provider!: Provider;
  const subscriptions: { dispose(): void }[] = [];

  commands.executeCommand = async (
    command: string,
    key: string,
    value: boolean,
  ) => {
    if (command === "setContext" && key === "spook.mcpEnabled")
      contexts.push(value);
  };
  lm.registerMcpServerDefinitionProvider = supported
    ? (id: string, given: Provider) => {
        registered.push(id);
        provider = given;
        return { dispose: () => registered.push("disposed") };
      }
    : undefined;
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
  const { update, status } = registerMcp(context, () => current);
  const changes: number[] = [];
  provider?.onDidChangeMcpServerDefinitions(() => changes.push(changes.length));

  return {
    status,
    contexts,
    reads,
    registered,
    changes,
    settings,
    update,
    context: () => contexts.at(-1),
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
  assert.deepEqual(mcp.contexts, [false]);
});

test("offer the endpoint of the connected home, without credentials", async () => {
  const mcp = host();

  mcp.connect(remote("https://home.example.org/", "Villa"));
  const [definition, ...others] = await mcp.definitions();
  await tick();

  assert.equal(others.length, 0);
  assert.equal(definition.label, "Home Assistant: Villa");
  assert.equal(definition.uri.toString(), "https://home.example.org/api/mcp");
  assert.equal(definition.headers, undefined);
  assert.equal(definition.version, "2026.12.1+1.0.0");
  assert.equal(mcp.context(), true);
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
  await tick();
  assert.equal(mcp.context(), false);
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
    await tick();
    assert.equal(mcp.context(), false, home);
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
  await tick();
  assert.equal(mcp.context(), true);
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
  await tick();
  assert.equal(mcp.context(), false);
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
  assert.ok(!JSON.stringify([resolved, mcp.contexts]).includes(sentinel));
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
    {
      uri: { scheme: "file", path: "/project/secrets.yaml" },
      isDirty: true,
      getText() {
        reads++;
        return `alarm_code: ${sentinel}\n`;
      },
    },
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
  const [offered] = await mcp.definitions();
  const resolved = await mcp.provider().resolveMcpServerDefinition(offered);
  assert.ok(resolved);
  assert.equal(resolved.uri.toString(), "https://home.example.org/api/mcp");
  assert.deepEqual(subscriptions, [
    { type: "config_entries/subscribe", fields: { type_filter: ["service"] } },
  ]);
  assert.equal(reads, 0);
  assert.ok(
    !JSON.stringify([offered, resolved, mcp.contexts]).includes(sentinel),
  );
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

  assert.deepEqual(mcp.registered, []);
  mcp.connect(remote("https://home.example.org"));
  mcp.connect(undefined);
  await tick();

  assert.equal(mcp.context(), false);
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

test("stop offering and clear the context on dispose", async () => {
  const mcp = host();
  mcp.connect(remote("https://home.example.org"));
  await tick();
  assert.equal(mcp.context(), true);

  mcp.dispose();
  assert.equal(mcp.context(), false);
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

test("Studio never offers a saved ingress address to an agent", async () => {
  const mcp = host({
    browserUrl: "https://studio.example.org/home/api/hassio_ingress/private/",
  });
  mcp.connect(remote("https://studio-code-server.invalid/"));
  assert.equal(await mcp.status(), "internal");
  assert.deepEqual(await mcp.definitions(), []);
});

test("Studio can offer the configured public address without passing proxy credentials", async () => {
  const mcp = host({ browserUrl: "https://studio.example.org/home/" });
  mcp.connect(remote("https://studio-code-server.invalid/"));
  const [provider] = await mcp.definitions();
  assert.equal(
    provider.uri.toString(),
    "https://studio.example.org/home/api/mcp",
  );
  assert.equal(provider.headers, undefined);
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
    [{}, "https://studio-code-server.invalid/", "studio"],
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
