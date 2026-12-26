import assert from "node:assert/strict";
import test from "node:test";

import { redactLog } from "../../../src/editor/logs/log-redaction.ts";

const key = (kind = "RSA PRIVATE KEY") => [
  `-----BEGIN ${kind}-----`,
  "Proc-Type: 4,ENCRYPTED",
  "DEK-Info: AES-128-CBC,0123456789ABCDEF",
  "",
  "MIIEpAIBAAKCAQEA7bq+Zk1/x9",
  "qk/abcdefghijklmnop+zzz",
  "Ab3=",
  `-----END ${kind}-----`,
];

const clean = (...lines: string[]) => redactLog(lines.join("\n")).split("\n");

// Whatever else a line keeps, none of these may be in it.
function assertGone(lines: string[], ...secrets: string[]) {
  const text = lines.join("\n");
  for (const secret of secrets) assert.ok(!text.includes(secret), text);
}

test("a secret far down a long log goes, and the other lines stay as they are", () => {
  const filler =
    "2026-12-26 10:00:00.123 INFO (MainThread) [spook] All is quiet";
  const lines = Array.from({ length: 2000 }, () => filler);
  lines[1998] =
    "2026-12-26 10:00:01.000 ERROR Login with password=hunter2 failed";
  const text = lines.join("\n");
  assert.ok(text.length > 100_000);

  lines[1998] = lines[1998].replace("hunter2", "[redacted]");
  assert.deepEqual(redactLog(text).split("\n"), lines);
});

test("one very long line is cut, and says so", () => {
  const [line, next] = clean("x ".repeat(60_000), "next");
  assert.equal(line.length, 100_001);
  assert.ok(line.endsWith("…"));
  assert.equal(next, "next");
});

test("what a person cannot see does not hide the name of a secret", () => {
  assertGone(clean("pass​word: hun​ter2"), "ter2");
});

test("a private key goes over all its lines", () => {
  for (const kind of [
    "PRIVATE KEY",
    "EC PRIVATE KEY",
    "PGP PRIVATE KEY BLOCK",
  ]) {
    const lines = clean("Loaded", ...key(kind), "Ready");
    assert.equal(lines.length, 10);
    assert.deepEqual(
      [lines[0], lines[1], lines[9]],
      ["Loaded", "[redacted]", "Ready"],
    );
    assertGone(lines, "MIIE", "abcdefgh", "Ab3=", "0123456789ABCDEF");
  }
  const certificate = "-----BEGIN CERTIFICATE-----";
  assert.deepEqual(clean(certificate, "MIIEpAIB"), [certificate, "MIIEpAIB"]);
});

test("a private key with words in front of every line goes as well", () => {
  const lines = clean(...key().map((line) => "[10:00:00] INFO: " + line));
  assertGone(lines, "MIIE", "abcdefgh");
  assert.ok(lines[4].startsWith("[10:00:00] INFO: "));
});

test("a private key that starts before the log does is found by its end", () => {
  const lines = clean("It works", ...key().slice(4), "Ready");
  assert.deepEqual(lines, [
    "It works",
    ...Array(4).fill("[redacted]"),
    "Ready",
  ]);
  const prefixed = clean(
    "It works",
    ...key()
      .slice(4)
      .map((line) => "[10:00:00] " + line),
  );
  assertGone(prefixed, "MIIE", "abcdefgh");
  assert.equal(prefixed[0], "It works");
});

test("private keys on one line go, and what is around them stays", () => {
  const one = key().join("\\n");
  const [line] = clean(`first ${one} then ${one} last`);
  assert.equal(line, "first [redacted] then [redacted] last");

  const [, joined] = clean("MIIEpAIBAAKCAQEA7bq", "Ab3=" + key()[7] + key()[0]);
  assert.equal(joined, "[redacted][redacted]");
});

test("a key that never ends does not take the whole log", () => {
  const lines = clean(key()[0], ...Array(200).fill("word"));
  assert.equal(lines[120], "[redacted]");
  assert.equal(lines[121], "word");
});

test("a secret on the line after its name goes", () => {
  assert.deepEqual(clean("password:", "hunter2", "next"), [
    "password:",
    "[redacted]",
    "next",
  ]);
  assert.deepEqual(clean('"api_key" :', '  "abc",', "}"), [
    '"api_key" :',
    "  [redacted]",
    "}",
  ]);
  assert.deepEqual(
    clean("  token: |", "    one two", "", "    three", "  name: hall"),
    [
      "  token: [redacted]",
      "    [redacted]",
      "",
      "    [redacted]",
      "  name: hall",
    ],
  );
  assert.deepEqual(
    clean('{"network_key": [', "  1,", "  2", "], ", '"name": 3}'),
    [
      '{"network_key": [redacted]',
      "  [redacted]",
      "  [redacted]",
      "], ",
      '"name": 3}',
    ],
  );
  assert.deepEqual(clean("network_key:", "- 1", "- 2", "name: hall"), [
    "network_key:",
    "[redacted]",
    "[redacted]",
    "name: hall",
  ]);
  // The next line can also be about something else.
  const other = "2026-12-26 10:00:00 INFO Ready";
  assert.deepEqual(clean("Asking for a token:", other), [
    "Asking for a token:",
    other,
  ]);
});

test("a secret in quotes goes up to where they close", () => {
  assert.deepEqual(clean('password="one two', 'th\\"ree" and more', "next"), [
    'password="[redacted]"',
    "[redacted] and more",
    "next",
  ]);
  assert.deepEqual(clean("{'token': 'one", "two', 'name': 'hall'}"), [
    "{'token': '[redacted]'",
    "[redacted], 'name': 'hall'}",
  ]);

  const lines = clean("password='one", ...Array(30).fill("word"));
  assert.equal(lines[20], "[redacted]");
  assert.equal(lines[21], "word");
});

test("a very long line takes no time", () => {
  const long = 1_000_000;
  for (const part of ["token", 'password="', "password: ", "\\", " ", "a.b@"]) {
    const line = part.repeat(long / part.length);
    const start = performance.now();
    redactLog(line);
    const took = performance.now() - start;
    assert.ok(took < 2000, `${part} took ${took} ms`);
  }
});

test("secrets in what integrations often log", () => {
  assertGone(
    clean(
      "DEBUG Cookie: session=first; other=second",
      'Received {"body": "{\\"password\\": \\"third one\\", \\"id\\": 1}"}',
      "Connecting to mqtt://user:fourth@broker:1883",
      "Authorization: Bearer fifthfifth",
      "SUPERVISOR_TOKEN=sixth",
    ),
    ..."first second third fourth fifth sixth".split(" "),
  );
});
