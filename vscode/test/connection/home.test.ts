import assert from "node:assert/strict";
import test from "node:test";
import { endpoint } from "../../src/connection/home.ts";

test("construct the socket URL and reject unsafe public addresses", () => {
  assert.equal(
    endpoint("https://example.org/home/"),
    "wss://example.org/home/api/websocket",
  );
  assert.equal(
    endpoint("http://127.0.0.1:8123"),
    "ws://127.0.0.1:8123/api/websocket",
  );
  for (const address of [
    "http://example.org",
    "https://a:b@example.org",
    "file:///tmp",
    "http://localhost.example.org",
  ]) {
    assert.throws(() => endpoint(address));
  }
});
