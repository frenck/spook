import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { mixedSecret } from "../adoption/mixed.mjs";
import { watchBrowserUrls } from "./server.mjs";

const supervisor = "ws://supervisor/core/websocket";
const other = "wss://other.invalid/api/websocket";
const token = "fixture-supervisor-credential";
const secret = "fixture-workspace-secret";
const auth = { type: "auth", access_token: token };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "spook-route-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, "pair");
  const env = {
    HASS_TOKEN: token,
    SUPERVISOR_TOKEN: token,
    SPOOK_TEST_HOME: "http://127.0.0.1:8123",
    SPOOK_TEST_PAIR_LOG: log,
    SPOOK_TEST_MIXED_SECRET: secret,
  };
  class Socket extends EventTarget {
    sent = [];
    send(data) {
      this.sent.push(data);
    }
  }
  // The preload replaces globalThis.WebSocket. Keep both that replacement
  // and its environment local to this test, with no network implementation.
  const context = {
    process: { env },
    WebSocket: Socket,
    URL,
    require: createRequire(import.meta.url),
  };
  runInNewContext(
    readFileSync(new URL("./route.cjs", import.meta.url), "utf8"),
    context,
  );
  return { WebSocket: context.WebSocket, marker: log + ".secret" };
}

function refused(socket, message, marker) {
  const count = socket.sent.length;
  assert.throws(
    () => socket.send(JSON.stringify(message)),
    (error) => {
      assert.equal(error.name, "Error");
      assert.ok(
        !error.message.includes(token) && !error.message.includes(secret),
      );
      return true;
    },
  );
  assert.equal(socket.sent.length, count);
  assert.equal(readFileSync(marker, "utf8"), ".");
}

test("each Supervisor socket can authenticate once and send normal requests", (t) => {
  const { WebSocket, marker } = fixture(t);
  const request = JSON.stringify({ type: "get_config", id: 1 });
  const first = new WebSocket(supervisor);
  const next = new WebSocket(supervisor);
  for (const socket of [first, next]) {
    socket.send(JSON.stringify(auth));
    socket.send(request);
    assert.deepEqual(socket.sent, [JSON.stringify(auth), request]);
  }
  assert.equal(existsSync(marker), false);
  refused(first, auth, marker);
});

for (const [name, url, message] of [
  ["app credential sent to another home", other, auth],
  [
    "previous app credential after switching homes",
    supervisor,
    { type: "auth", access_token: "previous-home-credential" },
  ],
  [
    "app credential in a request",
    supervisor,
    { type: "render_template", template: token },
  ],
  ["extra authentication fields", supervisor, { ...auth, id: 1 }],
  [
    "workspace secret sent to Supervisor",
    supervisor,
    { type: "render_template", template: secret },
  ],
  [
    "workspace secret sent to another home",
    other,
    { type: "render_template", template: secret },
  ],
]) {
  test("reject " + name + " without forwarding or logging values", (t) => {
    const { WebSocket, marker } = fixture(t);
    refused(new WebSocket(url), message, marker);
  });
}

for (const value of [token, secret]) {
  test(
    "refuse " +
      (value === token ? "app token" : "workspace secret") +
      " in a socket URL",
    (t) => {
      const { WebSocket, marker } = fixture(t);
      assert.throws(
        () => new WebSocket(other + "?key=" + value),
        /^Error: Blocked a secret in an outbound WebSocket request$/,
      );
      assert.equal(readFileSync(marker, "utf8"), ".");
    },
  );
}

function browserFixture() {
  const context = new EventEmitter();
  function tab(url = "about:blank") {
    return Object.assign(new EventEmitter(), {
      url: () => url,
      context: () => context,
    });
  }
  const page = tab();
  const finish = watchBrowserUrls(page, token);
  return { context, page, tab, finish };
}

test("remove browser listeners when reusing the Ingress context", () => {
  const { context, page, tab, finish } = browserFixture();
  const popup = tab("https://example.invalid/");
  context.emit("page", popup);
  context.emit("request", popup);
  finish();
  for (const target of [context, page, popup])
    assert.deepEqual(target.eventNames(), []);
});

for (const event of ["request", "framenavigated", "websocket", "page"]) {
  test(
    "detect a transient secret in a browser " +
      event +
      " URL without printing it",
    () => {
      const { context, tab, finish } = browserFixture();
      const popup = tab();
      context.emit("page", popup);
      const target = event === "request" || event === "page" ? context : popup;
      target.emit(
        event,
        tab(
          "https://example.invalid/" +
            (event === "request" ? "?q=" + mixedSecret : "#" + token),
        ),
      );
      target.emit(event, tab());
      assert.throws(finish, {
        message: "Studio exposed a secret in a browser URL",
      });
    },
  );
}
