import assert from "node:assert/strict";
import { test } from "node:test";

import { possibleCredential } from "../../../src/editor/configuration/credentials.ts";

test("finds a credential on the line of its key or below it", () => {
  for (const text of [
    "password: example_password",
    "password:\n  example_password",
    "password:\r\n  example_password\r\n",
    "mqtt:\n  password: # the broker\n\n    # changed last year\n    example_password",
    "- api_key:\n    example_key # note: rotate",
    '"token":\n  "example: token"',
    "access_token:\n  'example_token'",
  ])
    assert.equal(possibleCredential(text), true, text);
});

test("leaves references, empty values and settings alone", () => {
  for (const text of [
    "password: !secret mqtt_password",
    "password:\n  !secret mqtt_password",
    "token:\n  !input token",
    "password:\nusername: example",
    "- password:\n  username: example",
    "input:\n  token:\n    name: Token\n    selector:\n      text:",
    'secret:\n  "name": Secret',
    "token:\n  - name: Token",
    "password:\n  # filled in later\nusername: example",
  ])
    assert.equal(possibleCredential(text), false, text);
});

test("reads a key the way YAML does", () => {
  for (const key of ["pass\\u0077ord", "pass\\x77ord", "pass\\U00000077ord"]) {
    assert.equal(possibleCredential(`"${key}": example_password`), true, key);
    assert.equal(
      possibleCredential(`"${key}":\n  example_password`),
      true,
      key,
    );
    assert.equal(possibleCredential(`"${key}": !secret mqtt`), false, key);
  }
});

test("finds a credential with its key on a line of its own", () => {
  for (const text of [
    "? password\n: example_password",
    "mqtt:\r\n  ? 'wifi_password' # the broker\r\n\r\n  : example_password",
    '- ? "pass\\x77ord"\n  : example_password',
    "? token\n:\n  example_token",
  ])
    assert.equal(possibleCredential(text), true, text);

  for (const text of [
    "? password\n: !secret mqtt_password",
    "? token\n: !input token",
    "? password\nusername: example",
    "? token\n:\n  name: Token",
  ])
    assert.equal(possibleCredential(text), false, text);
});

test("stays fast on long runs of blank lines and comments", () => {
  const start = performance.now();
  possibleCredential("? password" + " \n# comment".repeat(50_000));
  possibleCredential("password:" + " \n# comment".repeat(50_000));
  possibleCredential("password:\n " + "a".repeat(500_000));
  assert.ok(performance.now() - start < 1000);
});

test("finds a credential whose key starts with the name of what it is for", () => {
  for (const text of [
    "wifi_password: example_password",
    "mqtt-password: example_password",
    "bot_token: example",
    "accesstoken: example",
    "headers:\n  X-API-Key: example",
    "headers: {X-Plex-Token: example}",
    "wifi_password:\n  example_password",
  ])
    assert.equal(possibleCredential(text), true, text);

  for (const text of [
    "wifi_password: !secret wifi_password",
    "token_count: 3",
    "passwordless: true",
    "entity_id: sensor.password_age",
  ])
    assert.equal(possibleCredential(text), false, text);
});

test("stays fast on a long word with many separators", () => {
  const start = performance.now();
  possibleCredential("a_-".repeat(200_000));
  assert.ok(performance.now() - start < 1000);
});
