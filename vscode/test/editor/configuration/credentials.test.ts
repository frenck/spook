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

test("stays fast on long runs of blank lines and comments", () => {
  const start = performance.now();
  possibleCredential("password:" + " \n# comment".repeat(50_000));
  possibleCredential("password:\n " + "a".repeat(500_000));
  assert.ok(performance.now() - start < 1000);
});
