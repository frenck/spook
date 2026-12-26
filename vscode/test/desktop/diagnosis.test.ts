import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import https from "node:https";
import { type AddressInfo, createServer, type Server } from "node:net";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";

import { explaining } from "../../src/connection/diagnosis.ts";
import { type Address, studioHome } from "../../src/connection/home.ts";
import { probeWebSocket } from "../../src/desktop/diagnosis.ts";

test("probe only the selected WebSocket endpoint without credentials or redirects", async (t) => {
  const request = new EventEmitter();
  const get = t.mock.method(https, "get", () => request);
  const base = "https://home.example/prefix/" as Address;
  await assert.rejects(probeWebSocket(studioHome));
  await assert.rejects(probeWebSocket((base + "?token=secret") as Address));
  await assert.rejects(
    probeWebSocket("https://user:secret@home.example/" as Address),
  );
  assert.equal(get.mock.callCount(), 0);

  const pending = probeWebSocket(base);
  const [url, options] = get.mock.calls[0].arguments;
  assert.ok(url instanceof URL && options?.headers);
  const key = (options.headers as http.OutgoingHttpHeaders)[
    "Sec-WebSocket-Key"
  ];
  assert.ok(typeof key === "string");
  assert.equal(url.href, base + "api/websocket");
  assert.deepEqual(options.headers, {
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": key,
  });
  assert.equal(Buffer.from(key, "base64").length, 16);
  assert.ok(options.signal instanceof AbortSignal);
  const destroy = t.mock.fn();
  request.emit("response", {
    statusCode: 302,
    headers: { location: "https://home.example/api/websocket" },
    destroy,
  });
  assert.equal(await pending, "refused");
  assert.equal(destroy.mock.callCount(), 1);
  assert.equal(get.mock.callCount(), 1);
});

test("close a successful upgrade immediately and propagate cancellation", async (t) => {
  const request = new EventEmitter();
  const get = t.mock.method(http, "get", () => request);
  const controller = new AbortController();
  const pending = probeWebSocket(
    "http://localhost:8123/" as Address,
    controller.signal,
  );
  const destroy = t.mock.fn();
  request.emit("upgrade", { statusCode: 101 }, { destroy });
  assert.equal(await pending, "upgraded");
  assert.equal(destroy.mock.callCount(), 1);
  controller.abort();
  assert.ok(get.mock.calls[0].arguments[1]?.signal?.aborted);
});

async function port(t: TestContext, server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return (server.address() as AddressInfo).port;
}

const page = { "content-type": "text/html" };
const line = { "content-type": "text/plain; charset=utf-8" };
for (const [what, status, headers, expected] of [
  [
    "a sign-in page elsewhere",
    302,
    { location: "https://login.example/cdn-cgi/access/login?private" },
    "guarded",
  ],
  ["a name and password", 401, { "www-authenticate": "Basic" }, "guarded"],
  ["a page that says no", 403, page, "guarded"],
  // Home Assistant does this to an address that it banned.
  ["a ban", 403, line, "refused"],
  ["a page of the same host", 302, { location: "/sign-in" }, "refused"],
  [
    "another name for the same home",
    301,
    { location: "https://home.example/api/websocket" },
    "refused",
  ],
  ["a redirect to nowhere", 302, { location: "http://[" }, "refused"],
  ["a proxy without a home behind it", 502, page, "unavailable"],
] as const)
  test(`${what} is ${expected}`, async (t) => {
    const server = http.createServer((_, response) => {
      response.writeHead(status, headers).end("private");
    });
    const address = `http://127.0.0.1:${await port(t, server)}/` as Address;
    assert.equal(await probeWebSocket(address), expected);
  });

// nginx asks for a client certificate on a page of its own.
for (const [title, expected] of [
  ["400 No required SSL certificate was sent", "certificate"],
  ["400 The SSL certificate error", "other_certificate"],
  ["400: Bad Request", "refused"],
])
  test(`"${title}" is ${expected}`, async (t) => {
    const request = new EventEmitter();
    t.mock.method(https, "get", () => request);
    const pending = probeWebSocket("https://home.example/" as Address);
    const answer = Readable.from([`<title>${title}</title>`]);
    request.emit(
      "response",
      Object.assign(answer, { statusCode: 400, headers: page }),
    );
    assert.equal(await pending, expected);
  });

test("a port without HTTPS says so, and a closed one says nothing certain", async (t) => {
  const look = explaining(probeWebSocket);
  const plain = await port(t, http.createServer());
  await assert.rejects(look(`https://127.0.0.1:${plain}/` as Address), {
    code: "in_the_way",
    message: "This address does not speak HTTPS. Try it with http://.",
  });

  // The way that Link does it, at an address that is not one of Link.
  const closing = createServer((socket) => {
    socket.once("data", () => socket.destroy());
  });
  await assert.rejects(
    look(`https://127.0.0.1:${await port(t, closing)}/` as Address),
    { code: "ECONNRESET" },
  );
});
