import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import test from "node:test";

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
    headers: { location: "https://other.example" },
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
