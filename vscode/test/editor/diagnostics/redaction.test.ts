import assert from "node:assert/strict";
import test from "node:test";

import {
  clipMiddle,
  headline,
  redact,
  redacted,
  safeLink,
  withoutHidden,
} from "../../../src/editor/diagnostics/redaction.ts";

test("a long traceback keeps its end, where the exception is", () => {
  const frame = '  File "/config/custom_components/hue/light.py", line 42';
  const trace = [
    "Traceback (most recent call last):",
    ...Array.from({ length: 300 }, () => frame),
    "ValueError: no such light",
  ].join("\n");

  const lines = clipMiddle(trace, 1000).split("\n");
  assert.ok(lines.join("\n").length <= 1002);
  assert.equal(lines[0], "Traceback (most recent call last):");
  assert.equal(lines.at(-1), "ValueError: no such light");
  assert.equal(lines.filter((line) => line === "…").length, 1);
  assert.ok(lines.slice(1, -1).every((line) => [frame, "…"].includes(line)));

  assert.equal(clipMiddle("short", 1000), "short");
  assert.match(clipMiddle("a".repeat(2000) + "b", 1000), /^a+\n…\na+b$/);
});

test("characters that nobody sees do not come along", () => {
  const hidden = "\u200b\u2066\ufeff\ufe0f\u{e0101}\u{e0041}";
  assert.equal(withoutHidden(`Hall${hidden} é 灯 👻`), "Hall é 灯 👻");
});

test("URLs keep scheme, host and path but lose credentials and secrets", () => {
  assert.equal(
    redact("GET https://admin:hunter2@bridge.local:8443/api/lights failed."),
    `GET https://${redacted}@bridge.local:8443/api/lights failed.`,
  );
  assert.equal(
    redact("see https://x.test/cb?code=abc&page=2#access_token=q"),
    `see https://x.test/cb?code=${redacted}&page=2#access_token=${redacted}`,
  );
  assert.equal(
    redact("POST http://ha.local:8123/api/webhook/AbCdEf123456 -> 200"),
    `POST http://ha.local:8123/api/webhook/${redacted} -> 200`,
  );
  assert.equal(
    redact("https://api.telegram.org/bot123456:ABC-def_ghi/sendMessage"),
    `https://api.telegram.org/bot${redacted}/sendMessage`,
  );
  assert.equal(
    redact("mqtt://user:sec@ret@broker.local:1883"),
    `mqtt://${redacted}@broker.local:1883`,
  );
});

test("headers, bearer tokens and web tokens are masked", () => {
  assert.equal(
    redact("Authorization: Bearer abcdef0123456789"),
    `Authorization: ${redacted}`,
  );
  assert.equal(
    redact('{"Authorization": "Basic dXNlcjpwYXNz"}'),
    `{"Authorization": "${redacted}"}`,
  );
  assert.equal(
    redact("sent bearer abcdefghijklmnop to host"),
    `sent Bearer ${redacted} to host`,
  );
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJhYmMifQ.c2lnbmF0dXJlLXBhcnQ";
  assert.equal(
    redact("token " + jwt + " expired"),
    `token ${redacted} expired`,
  );
});

test("secrets in key value pairs are masked in prose, JSON and Python dumps", () => {
  assert.equal(
    redact("password=hunter2 user=bob"),
    `password=${redacted} user=bob`,
  );
  assert.equal(
    redact("{'api_key': 'abc 123', 'host': 'x'}"),
    `{'api_key': '${redacted}', 'host': 'x'}`,
  );
  assert.equal(
    redact('{"client_secret": "s3cr3t", "name": "n"}'),
    `{"client_secret": "${redacted}", "name": "n"}`,
  );
  assert.equal(redact("X-Api-Key: 12345"), `X-Api-Key: ${redacted}`);
  assert.equal(
    redact("refresh_token=abc&x=1"),
    `refresh_token=${redacted}&x=1`,
  );
});

test("emails, long tokens and home directories are masked", () => {
  assert.equal(
    redact("login for a.b+c@example.org failed"),
    "login for [email] failed",
  );
  assert.equal(
    redact("webhook 0123456789abcdef0123456789abcdef called"),
    `webhook ${redacted} called`,
  );
  assert.equal(
    redact("key Zm9vQmFyQmF6MTIzNDU2Nzg5MEFiQ2RFZkdoSWo ok"),
    `key ${redacted} ok`,
  );
  assert.equal(
    redact(
      "File /home/frenck/.homeassistant/x.py and /Users/me/Code and C:\\Users\\me\\a",
    ),
    "File /home/~/.homeassistant/x.py and /Users/~/Code and C:\\Users\\~\\a",
  );
});

test("useful identifiers survive", () => {
  const text =
    "sensor.very_long_energy_consumption_total_2024_month unavailable; entry 0b3c4d5e-1111-2222-3333-444455556666 at components/zha/core/gateway.py:123";
  assert.equal(redact(text), text);
  assert.equal(
    redact("Authentication failed for user"),
    "Authentication failed for user",
  );
});

test("redaction is idempotent and strips control characters", () => {
  const once = redact(
    "Authorization: Bearer abcdef0123456789 https://u:p@h.test/?token=1 password=x",
  );
  assert.equal(redact(once), once);
  assert.equal(redact("a\u001b[31mred\u001b[0m\u0000b"), "aredb");
});

test("headline is the first non empty line, redacted and clipped", () => {
  assert.equal(headline("\n  \n token=abc\nmore", 120), `token=${redacted}`);
  assert.equal(headline("x".repeat(300), 10), "x".repeat(10) + "…");
  assert.equal(headline("", 120), "");
});

test("only web links without credentials are followed, and secrets are dropped", () => {
  assert.equal(
    safeLink(" https://www.home-assistant.io/integrations/zha#top "),
    "https://www.home-assistant.io/integrations/zha",
  );
  assert.equal(
    safeLink("https://x.test/help?topic=a&token=abc"),
    "https://x.test/help?topic=a",
  );
  assert.equal(safeLink("https://user:pw@x.test/"), undefined);
  assert.equal(safeLink("javascript:alert(1)"), undefined);
  assert.equal(safeLink("file:///etc/passwd"), undefined);
  assert.equal(safeLink("command:workbench.action.reload"), undefined);
  assert.equal(safeLink("not a url"), undefined);
  assert.equal(safeLink(42), undefined);
});

test("spook.boo repair pages keep their heading anchor, other fragments go", () => {
  assert.equal(
    safeLink(" https://spook.boo/alert#unknown-notifiers "),
    "https://spook.boo/alert#unknown-notifiers",
  );
  assert.equal(
    safeLink(
      "https://spook.boo/alert?utm_source=spook&utm_medium=referral#unknown-notifiers",
    ),
    "https://spook.boo/alert?utm_source=spook&utm_medium=referral#unknown-notifiers",
  );
  assert.equal(
    safeLink("https://spook.boo/alert?token=abc#unknown-notifiers"),
    "https://spook.boo/alert#unknown-notifiers",
  );
  assert.equal(
    safeLink("https://spook.boo/alert#Unknown-Notifiers"),
    "https://spook.boo/alert",
  );
  assert.equal(
    safeLink("https://spook.boo/alert#access_token=abc"),
    "https://spook.boo/alert",
  );
  assert.equal(
    safeLink("https://spook.boo/alert#" + "a".repeat(32)),
    "https://spook.boo/alert",
  );
  assert.equal(
    safeLink("https://spook.boo/blog/post#unknown-notifiers"),
    "https://spook.boo/blog/post",
  );
  assert.equal(
    safeLink("http://spook.boo/alert#unknown-notifiers"),
    "http://spook.boo/alert",
  );
  assert.equal(
    safeLink("https://www.spook.boo/alert#unknown-notifiers"),
    "https://www.spook.boo/alert",
  );
  assert.equal(
    safeLink("https://spook.boo.example/alert#unknown-notifiers"),
    "https://spook.boo.example/alert",
  );
  assert.equal(
    safeLink("https://u:p@spook.boo/alert#unknown-notifiers"),
    undefined,
  );
});

test("mask relative webhooks, encoded URL parameters and complete cookie headers", () => {
  assert.equal(
    redact("POST /api/webhook/short-value HTTP/1.1"),
    "POST /api/webhook/[redacted] HTTP/1.1",
  );
  assert.doesNotMatch(redact("https://x.test/?%74oken=secret123"), /secret123/);
  assert.equal(
    redact("Cookie: session=abc; auth=other; third=oops\nnext"),
    "Cookie: [redacted]\nnext",
  );
  assert.equal(safeLink("https://x.test/api/webhook/short-value"), undefined);
  assert.equal(safeLink("https://x.test/%77ebhook/short-value"), undefined);
  assert.equal(
    safeLink(
      "https://x.test/help?next=https%3A%2F%2Fuser%3Apass%40example.org",
    ),
    "https://x.test/help",
  );
});

// Each of these is a line as Home Assistant or an integration prints it.
const raw = String.raw;

test("a quote inside a password in JSON does not end it", () => {
  for (const [line, expected] of [
    [
      raw`{"password": "winter\"newyear", "host": "x"}`,
      raw`{"password": "[redacted]", "host": "x"}`,
    ],
    // Python prints bytes with one more backslash.
    [
      raw`on home: b'{"password": "winter\\"newyear", "host": "x"}'`,
      raw`on home: b'{"password": "[redacted]", "host": "x"}'`,
    ],
    // JSON in a text of JSON.
    [
      raw`{"body": "{\"password\": \"winter\\\"newyear\", \"id\": 1}"}`,
      raw`{"body": "{\"password\": \"[redacted]\", \"id\": 1}"}`,
    ],
    [raw`password="winter`, raw`password="[redacted]"`],
  ])
    assert.equal(redact(line), expected);
});

test("a wrong option does not say what somebody filled in", () => {
  const where = "expected str @ data['password']. Got ";
  assert.equal(redact(where + "'winter2026'"), where + redacted);
  assert.equal(redact(where + "None"), where + "None");
  const inCore = "expected str for dictionary value 'mqtt->password', got ";
  assert.equal(redact(inCore + "'winter 2026'"), inCore + redacted);
  const other = "expected int @ data['port']. Got 'high'";
  assert.equal(redact(other), other);
});

test("a password of several words goes when its name starts the line", () => {
  assert.equal(
    redact("mqtt:\n  password: correct horse battery\n  port: 1883"),
    `mqtt:\n  password: ${redacted}\n  port: 1883`,
  );
  assert.equal(
    redact("- wifi_password: correct horse"),
    `- wifi_password: ${redacted}`,
  );
});

test("the keys of ESPHome and of a radio network are masked", () => {
  const key = "LvAjZgj7s0q/quUTrMB9A4tcr4P+b0LEw5/Q3ymDFIg=";
  assert.equal(redact("key: " + key), "key: " + redacted);
  assert.equal(
    redact(`Wrong key ${key}, sorry`),
    `Wrong key ${redacted}, sorry`,
  );
  assert.equal(
    redact('{"network_key": [1, 3, 5, 7], "channel": 15}'),
    `{"network_key": ${redacted}, "channel": 15}`,
  );
  assert.equal(redact("network_key: 0x01, 0x03"), `network_key: ${redacted}`);
});

test("a code of three digits is no secret, and neither is an error", () => {
  for (const line of [
    "Error refreshing the token: 401",
    "Error refreshing the token: 503, message='Unavailable'",
    "Authorization: 401",
    "InvalidTokenError: signature expired",
  ])
    assert.equal(redact(line), line);
  assert.equal(redact("token: 4012"), `token: ${redacted}`);
});

test("a very long line takes no time", () => {
  const long = 100_000;
  const lines: Record<string, string> = {
    dots: "https://x.test/" + ".".repeat(long) + "a",
    questions: "https://x.test/" + "?".repeat(long),
    webTokens: "eyJ-".repeat(long / 4),
    names: "token".repeat(long / 5),
    assignments: "token=".repeat(long / 6),
    lists: "network_key=[".repeat(long / 13),
    quotes: 'password="'.repeat(long / 10),
    backslashes: raw`password=\"` + "\\".repeat(long),
    spaces: "password" + " ".repeat(long),
    wrongOptions: "token. got ".repeat(long / 11),
    base64: "/+aA".repeat(long / 4),
  };
  for (const [name, line] of Object.entries(lines)) {
    const start = performance.now();
    redact(line);
    const took = performance.now() - start;
    assert.ok(took < 1000, `${name} took ${took} ms`);
  }
});
