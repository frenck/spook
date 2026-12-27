import assert from "node:assert/strict";
import test from "node:test";

import { callbackFor } from "../../src/web/callback.ts";

const id = "frenck.spook";
const web =
  "https://vscode.dev/callback?vscode-reqid=1c8d6a4e-5b0f-4c1e-9d3a-7f2b8e6a4c10&vscode-scheme=vscode&vscode-authority=frenck.spook&vscode-path=/callback";

test("use the origin of the editor callback as client_id", () => {
  assert.deepEqual(callbackFor(web, id), {
    redirectUri: web,
    clientId: "https://vscode.dev/",
  });
  assert.equal(
    callbackFor("https://my-editor.example:8443/callback?x=1", id).clientId,
    "https://my-editor.example:8443/",
  );
});

test("accept a development server on this machine over http", () => {
  assert.equal(
    callbackFor("http://localhost:3000/callback?x=1", id).clientId,
    "http://localhost:3000/",
  );
  assert.equal(
    callbackFor("http://127.0.0.1:3000/callback", id).clientId,
    "http://127.0.0.1:3000/",
  );
});

test("accept an editor that is not the standard web callback", () => {
  assert.equal(
    callbackFor("https://codespace.example/auth/done", id).clientId,
    "https://codespace.example/",
  );
});

test("refuse a callback address the browser cannot use", () => {
  for (const address of [
    "",
    "not a url",
    // Desktop: the editor has no way to receive a browser callback.
    "vscode://frenck.spook/callback",
    "http://vscode.dev/callback",
    "http://192.168.1.10:8080/callback",
    "https://user:secret@vscode.dev/callback",
    "https://vscode.dev/callback#fragment",
    "https://203.0.113.7/callback",
    "https://[2001:db8::1]/callback",
    "https://vscode.dev/callback?" + "a".repeat(2100),
    web.replace("frenck.spook", "someone.else"),
  ]) {
    assert.throws(
      () => callbackFor(address, id),
      { code: "unsuitable_callback" },
      address.slice(0, 60),
    );
  }
});

test("compare the extension in the callback without case", () => {
  assert.ok(callbackFor(web.replace("frenck.spook", "Frenck.Spook"), id));
});
