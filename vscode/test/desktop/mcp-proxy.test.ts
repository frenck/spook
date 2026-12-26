import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import test, { type TestContext } from "node:test";

import { desktopMcpProxy } from "../../src/desktop/mcp-proxy.ts";
import { sessionWatch } from "../../src/desktop/session-watch.ts";
import { fakeRemote } from "../home.ts";
import { proofFrom } from "./street.ts";

async function fixture(
  t: TestContext,
  respond: (id: number, res: ServerResponse) => Promise<void>,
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
      res.end(JSON.stringify(proofFrom(["saved"], text)));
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
  const url = "http://127.0.0.1:" + address.port + "/prefix/";
  const remote = fakeRemote({
    home: url,
    client: { homeassistant: "2026.12.1" },
  });
  const saved = { home: url, clientId: "editor", refreshToken: "saved" };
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

  return { post, sub, lifetime, calls, exchanges: () => exchanges };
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
