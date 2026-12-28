import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";

import { studioHome } from "../../src/connection/home.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeRemote } from "../home.ts";

fakeVscode({ version: "1.130.0" });
const { studioMcp } = await import("../../src/desktop/studio.ts");

const app = { HASS_SERVER: "http://supervisor/core", HASS_TOKEN: "app-only" };
const own = fakeRemote({
  home: studioHome,
  client: { homeassistant: "2026.12.1" },
});

// The Supervisor of an app, with a home behind it. The name only exists in the
// network of the apps.
async function supervisor(t: TestContext, status = 200) {
  const calls: { url?: string; headers: string[]; text: string }[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    calls.push({ url: request.url, headers: request.rawHeaders, text });
    response.writeHead(status).end('{"id":1}');
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (to: string | URL, init?: RequestInit) => {
    const { hostname, origin, href } = new URL(to);
    return real(
      hostname === "supervisor"
        ? href.replace(origin, "http://127.0.0.1:" + address.port)
        : href,
      init,
    );
  });
  return calls;
}

async function started(t: TestContext, trusted = () => true) {
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const server = await studioMcp(app, trusted)!.start(
    own,
    lifetime.signal,
    () => true,
  );
  assert.ok(server);
  return () =>
    fetch(server.url, {
      method: "POST",
      headers: {
        authorization: server.authorization,
        "content-type": "application/json",
        "mcp-protocol-version": "2025-06-18",
      },
      body: '{"id":1}',
    });
}

test("Copilot in Studio gets to the home through the Supervisor, as the app", async (t) => {
  const calls = await supervisor(t);
  const ask = await started(t);
  assert.deepEqual(await (await ask()).json(), { id: 1 });

  const [{ url, headers, text }] = calls;
  assert.equal(calls.length, 1);
  assert.equal(url, "/core/api/mcp");
  assert.equal(text, '{"id":1}');

  // The Supervisor only passes on the headers it knows, and compares their
  // names with the capitals in them. Without these, Home Assistant refuses.
  const value = (name: string) => headers[headers.indexOf(name) + 1];
  assert.ok(headers.includes("Accept"));
  assert.equal(value("Accept"), "application/json, text/event-stream");
  assert.ok(headers.includes("MCP-Protocol-Version"));
  assert.equal(value("MCP-Protocol-Version"), "2025-06-18");
  assert.equal(value("Authorization"), "Bearer app-only");
});

test("a refusal does not stop Copilot from asking again", async (t) => {
  const calls = await supervisor(t, 401);
  const ask = await started(t);
  assert.equal((await ask()).status, 502);
  assert.equal((await ask()).status, 502);
  assert.equal(calls.length, 2);
});

test("the access of the app is only for its own home, in a trusted workspace", async (t) => {
  const calls = await supervisor(t);
  let trusted = true;
  const ask = await started(t, () => trusted);
  trusted = false;
  assert.equal((await ask()).status, 503);
  assert.deepEqual(calls, []);

  const mcp = studioMcp(app, () => true)!;
  const other = fakeRemote({ home: "https://cabin.example.org/" });
  assert.ok(mcp.takes(own));
  assert.ok(!mcp.takes(other));
  assert.ok(!mcp.ready(other));
});

test("without the access of the app, there is no way for Copilot", () => {
  for (const environment of [
    {},
    { HASS_SERVER: app.HASS_SERVER },
    { ...app, HASS_SERVER: "http://supervisor.example/core" },
    { ...app, SUPERVISOR_TOKEN: "different" },
  ])
    assert.equal(
      studioMcp(environment, () => true),
      undefined,
    );
});
