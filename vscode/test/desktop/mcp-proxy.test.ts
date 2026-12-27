import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import test, { type TestContext } from "node:test";

import { desktopMcpProxy } from "../../src/desktop/mcp-proxy.ts";
import { sessionWatch } from "../../src/desktop/session-watch.ts";
import { fakeRemote } from "../home.ts";
import { at, proofFrom } from "./street.ts";

type Street = {
  host?: string;
  knows?: string[];
  // Other addresses that are saved for the home.
  also?: string[];
  // What a request gets when it does not make it to the home.
  instead?: (to: URL) => Response | undefined;
};

async function fixture(
  t: TestContext,
  respond: (id: number, res: ServerResponse) => Promise<void>,
  { host = "127.0.0.1", knows = ["saved"], also = [], instead }: Street = {},
) {
  let exchanges = 0;
  const calls: string[] = [];
  const home = createServer(async (req, res) => {
    if (req.url === "/prefix/auth/token") {
      exchanges++;
      res.end(
        JSON.stringify({
          access_token: "access-" + exchanges,
          expires_in: 30,
        }),
      );
      return;
    }
    let text = "";
    for await (const part of req) text += part;
    if (req.url === "/prefix/api/spook/editor/proof") {
      res.end(JSON.stringify(proofFrom(knows, text) ?? {}));
      return;
    }
    if (req.url === "/prefix/api/repairs/issues/fix") {
      res.end("{}");
      return;
    }
    assert.equal(req.url, "/prefix/api/mcp");
    assert.equal(req.headers.cookie, undefined);
    const { id } = JSON.parse(text);
    calls.push(id + " " + req.headers.authorization);
    await respond(id, res);
  });
  const lifetime = new AbortController();
  t.after(() => {
    lifetime.abort();
    home.close();
    home.closeAllConnections();
  });
  home.listen(0, "127.0.0.1");
  await once(home, "listening");
  const address = home.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://" + host + ":" + address.port + "/prefix/";
  // The other names only exist in a test.
  const real = globalThis.fetch;
  const origin = "http://127.0.0.1:" + address.port;
  const asked: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (to: string | URL, init?: RequestInit) => {
      const target = new URL(to);
      // The endpoint of the proxy itself.
      if (target.hostname === "127.0.0.1" && target.port !== `${address.port}`)
        return real(to, init);

      asked.push(target.protocol + "//" + target.hostname + target.pathname);
      return instead?.(target) ?? real(origin + target.pathname, init);
    },
  );
  const remote = fakeRemote({
    home: url,
    client: { homeassistant: "2026.12.1" },
  });
  const saved = {
    home: url,
    clientId: "editor",
    refreshToken: "saved",
    addresses: [url, ...also].map(at),
  };
  const sub = await sessionWatch(
    { onDidChange: () => ({ dispose() {} }) },
    { get: async () => saved },
    url,
    saved.refreshToken,
  )(remote);
  t.after(() => sub.dispose());
  const proxy = await desktopMcpProxy(remote, lifetime.signal, () => true);
  assert.ok(proxy);
  const post = (id: number, extra = {}) =>
    fetch(proxy.url, {
      method: "POST",
      headers: {
        authorization: proxy.authorization,
        "Content-Type": "application/json",
        cookie: "local",
        ...extra,
      },
      body: JSON.stringify({ id, jsonrpc: "2.0", method: "tools/call" }),
    });

  return {
    post,
    sub,
    lifetime,
    calls,
    asked,
    saved,
    remote,
    exchanges: () => exchanges,
  };
}

test(
  "renew once during an in-flight call without replaying or interrupting it",
  { timeout: 10000 },
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    t.after(finish);
    const { post, sub, lifetime, calls, exchanges } = await fixture(
      t,
      async (id, res) => {
        if (id === 1) {
          entered();
          await pending;
        }
        if (id === 4) {
          res.writeHead(307, { Location: "/elsewhere" }).end();
          return;
        }
        res.end(JSON.stringify({ id }));
      },
    );
    assert.equal((await post(0, { authorization: "wrong" })).status, 403);
    assert.equal(
      (await post(0, { origin: "https://site.example" })).status,
      403,
    );
    assert.equal(exchanges(), 0);
    const first = post(1);
    await started;
    t.mock.timers.tick(31000);
    const newer = await Promise.all([post(2), post(3)]);
    assert.deepEqual(await Promise.all(newer.map((r) => r.json())), [
      { id: 2 },
      { id: 3 },
    ]);
    finish();
    assert.deepEqual(await (await first).json(), { id: 1 });
    assert.equal((await post(4)).status, 502);
    assert.equal(exchanges(), 2);
    assert.deepEqual(calls.sort(), [
      "1 Bearer access-1",
      "2 Bearer access-2",
      "3 Bearer access-2",
      "4 Bearer access-2",
    ]);
    sub.dispose();
    assert.equal((await post(5)).status, 503);
    lifetime.abort();
    await assert.rejects(post(6));
    assert.equal(calls.length, 4);
  },
);

test(
  "a rejected grant is replaced for the next call without replay or late eviction",
  { timeout: 10000 },
  async (t) => {
    let rejectLate!: () => void;
    const late = new Promise<void>((resolve) => {
      rejectLate = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    t.after(rejectLate);
    const { post, calls, exchanges } = await fixture(t, async (id, res) => {
      if (id === 1) {
        entered();
        await late;
      }
      if (id <= 2) res.writeHead(401).end();
      else res.end(JSON.stringify({ id }));
    });
    const slow = post(1);
    await started;
    assert.equal((await post(2)).status, 502);
    const next = await Promise.all([post(3), post(4)]);
    assert.deepEqual(await Promise.all(next.map((r) => r.json())), [
      { id: 3 },
      { id: 4 },
    ]);
    rejectLate();
    assert.equal((await slow).status, 502);
    assert.deepEqual(await (await post(5)).json(), { id: 5 });
    assert.equal(exchanges(), 2);
    assert.deepEqual(calls.sort(), [
      "1 Bearer access-1",
      "2 Bearer access-1",
      "3 Bearer access-2",
      "4 Bearer access-2",
      "5 Bearer access-2",
    ]);
  },
);

test(
  "stream a large tool result before the upstream finishes",
  { timeout: 10000 },
  async (t) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    t.after(finish);
    const { post } = await fixture(t, async (_, res) => {
      res.write('{"result":"');
      await pending;
      res.end("x".repeat(5 * 1024 * 1024) + '"}');
    });
    const response = await post(1);
    finish();
    assert.equal((await response.json()).result.length, 5 * 1024 * 1024);
  },
);

test(
  "over plain HTTP, only a home that proves itself gets a token and a call",
  { timeout: 10000 },
  async (t) => {
    const answer = async (id: number, res: ServerResponse) => {
      res.end(JSON.stringify({ id }));
    };
    const host = "homeassistant.local";
    const home = await fixture(t, answer, { host });
    assert.deepEqual(await (await home.post(1)).json(), { id: 1 });
    assert.deepEqual(home.calls, ["1 Bearer access-1"]);
    t.mock.restoreAll();

    const stranger = await fixture(t, answer, { host, knows: [] });
    assert.equal((await stranger.post(1)).status, 502);
    assert.equal(stranger.exchanges(), 0);
    assert.deepEqual(stranger.calls, []);
  },
);

const overHTTP = "homeassistant.local";
const overHTTPS = "https://house.example/prefix/";
const echo = async (id: number, res: ServerResponse) => {
  res.end(JSON.stringify({ id }));
};

test(
  "connected over plain HTTP, a call goes to the saved address with HTTPS",
  { timeout: 10000 },
  async (t) => {
    const { post, asked, saved, remote } = await fixture(t, echo, {
      host: overHTTP,
      also: [overHTTPS],
    });
    assert.deepEqual(await (await post(1)).json(), { id: 1 });
    assert.deepEqual(asked, [
      "https://house.example/prefix/auth/token",
      "https://house.example/prefix/api/mcp",
    ]);

    // What this window asks for itself stays with the address it is on.
    asked.length = 0;
    await remote.repairRequest!(undefined, {}, AbortSignal.timeout(5000)).catch(
      () => undefined,
    );
    assert.ok(asked.length);
    assert.ok(asked.every((url) => url.startsWith("http://" + overHTTP)));

    // Taken away from the home, so nothing goes there any more.
    asked.length = 0;
    saved.addresses.pop();
    assert.deepEqual(await (await post(2)).json(), { id: 2 });
    assert.ok(asked.every((url) => url.startsWith("http://" + overHTTP)));
  },
);

test(
  "connected over HTTPS or on the computer itself, a call stays there",
  { timeout: 10000 },
  async (t) => {
    const { post, asked } = await fixture(t, echo, { also: [overHTTPS] });
    assert.deepEqual(await (await post(1)).json(), { id: 1 });
    assert.ok(asked.every((url) => url.startsWith("http://127.0.0.1")));
  },
);

test(
  "without an answer over HTTPS, a call goes over plain HTTP from then on",
  { timeout: 10000 },
  async (t) => {
    const { post, asked, calls } = await fixture(t, echo, {
      host: overHTTP,
      also: [overHTTPS],
      instead(to) {
        if (to.protocol === "https:") throw new TypeError("fetch failed");
        return undefined;
      },
    });
    assert.deepEqual(await (await post(1)).json(), { id: 1 });
    assert.deepEqual(await (await post(2)).json(), { id: 2 });
    assert.equal(calls.length, 2);
    assert.deepEqual(
      asked.filter((url) => url.startsWith("https:")),
      ["https://house.example/prefix/auth/token"],
    );
  },
);

for (const [what, answer, next] of [
  ["never arrives", undefined, "http:"],
  ["stops at a gateway", 502, "http:"],
  ["is refused by Home Assistant", 400, "https:"],
] as const) {
  test(
    "a call over HTTPS that " +
      what +
      " is not sent again, the next goes over " +
      next,
    { timeout: 10000 },
    async (t) => {
      let failing = true;
      const { post, asked, calls } = await fixture(t, echo, {
        host: overHTTP,
        also: [overHTTPS],
        instead(to) {
          if (!failing || to.protocol !== "https:") return undefined;
          if (!to.pathname.endsWith("/api/mcp")) return undefined;
          if (!answer) throw new TypeError("fetch failed");
          return new Response(null, { status: answer });
        },
      });
      assert.equal((await post(1)).status, 502);
      assert.deepEqual(calls, []);

      failing = false;
      assert.deepEqual(await (await post(2)).json(), { id: 2 });
      assert.equal(asked.at(-1)!.split("//")[0], next);
    },
  );
}

for (const mode of ["client cancellation", "home switch"]) {
  test(
    "stop an in-flight tool response on " + mode,
    { timeout: 10000 },
    async (t) => {
      let closed!: () => void;
      const upstreamClosed = new Promise<void>((resolve) => {
        closed = resolve;
      });
      const { post, lifetime } = await fixture(t, async (_, res) => {
        res.on("close", closed);
        res.write('{"result":"');
      });
      const response = await post(1);
      const reader = response.body!.getReader();
      assert.equal((await reader.read()).done, false);
      if (mode === "home switch") {
        lifetime.abort();
        await assert.rejects(reader.read());
      } else await reader.cancel();
      await upstreamClosed;
    },
  );
}
