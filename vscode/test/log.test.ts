import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";

import {
  type EntryName,
  lastLines,
  line,
  note,
  noteMistake,
  openLog,
  reasonOf,
  timed,
} from "../src/log.ts";
import { capabilityNames } from "../src/protocol/capabilities.ts";

const secrets = [
  "eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJhIn0.c2VjcmV0",
  "https://kitchen.example:8123/config?code=abc",
  "192.168.1.20",
  "fe80::1",
  "light.hallway",
  "alias: Night light\nactions: []",
  "Lee's house",
  "2026.12.1 at kitchen.example",
  "1.2.3.4",
  { toString: () => "light.hallway" },
  ["light.hallway"],
  Symbol.iterator.description,
  undefined,
  null,
  Number.NaN,
];
const fields: Record<EntryName, string[]> = {
  started: ["extension", "app", "editor", "place", "system"],
  connected: ["homeassistant", "spook", "protocol"],
  capabilities: ["capabilities"],
  incapable: ["capabilities"],
  notConnected: [],
  lost: ["reason"],
  disconnected: [],
  ready: ["milliseconds"],
  failed: ["step", "reason", "milliseconds"],
  requestFailed: ["group", "request", "reason", "milliseconds"],
  requestSlow: ["group", "request", "milliseconds"],
  mistake: ["part", "kind"],
};

function open(t: TestContext) {
  const lines: string[] = [];
  const log = openLog({
    info: (text) => lines.push("info " + text),
    warn: (text) => lines.push("warn " + text),
  });
  t.after(() => log.dispose());
  return lines;
}

test("nothing private can get into any line, whatever is passed", () => {
  // Text around a version is refused, and so is an address of four numbers.
  const allowed = /^(?:other|unknown|none)$/;
  for (const name of Object.keys(fields) as EntryName[]) {
    const names = fields[name];
    const template = line(name, {} as never);
    assert.doesNotMatch(template, /[{}]|undefined/, name);

    for (const secret of secrets) {
      const values = Object.fromEntries(names.map((key) => [key, secret]));
      const text = line(name, values as never);
      assert.equal(text, template, name + ": " + String(secret));
    }
  }
  for (const secret of secrets)
    assert.match(reasonOf(secret), allowed, String(secret));
});

test("the text of an error stays out, its known code gets in", () => {
  const error = Object.assign(new Error("connect to 192.168.1.20 failed"), {
    code: "ECONNREFUSED",
  });
  assert.equal(reasonOf(error), "ECONNREFUSED");
  assert.equal(
    reasonOf(new Error("kitchen.example", { cause: error })),
    "ECONNREFUSED",
  );
  assert.equal(
    reasonOf(Object.assign(new Error(), { code: "light.hallway" })),
    "other",
  );
});

test("versions, known words and whole numbers read as they are", () => {
  assert.equal(
    line("connected", {
      homeassistant: "2026.12.1",
      spook: "6.2.0.beta1",
      protocol: 1,
    }),
    "Connected to Home Assistant 2026.12.1 with Spook 6.2.0.beta1, protocol 1",
  );
  assert.equal(
    line("requestFailed", {
      group: "Traces",
      request: "trace/get",
      reason: "timeout",
      milliseconds: 30000.4,
    }).split(": ")[1],
    "trace/get failed",
  );
  assert.equal(
    line("capabilities", {
      capabilities: ["script.open", "light.hallway", "editor.search"],
    }),
    "This Spook can do: editor.search, script.open",
  );
});

test("a failure that repeats is one line with a count", (t) => {
  const written = open(t);
  note("disconnected", {});
  for (let i = 0; i < 100; i++)
    note("failed", { step: "connect", reason: "timeout", milliseconds: i });

  // The channel has them all. The report keeps how it began.
  assert.equal(written.length, 101);
  assert.match(written[1], /^warn /);
  const lines = lastLines();
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ Disconnected$/);
  assert.match(lines[1], /timeout, after 99 ms \(100 times\)$/);
});

test("only a mistake of Spook itself is written down as one", (t) => {
  const lines = open(t);
  noteMistake("suggestions", new TypeError("light.hallway is not a function"));
  noteMistake("suggestions", new Error("The home did not answer"));
  noteMistake("hovers", "light.hallway");
  assert.deepEqual(lines, [
    "warn Spook made a mistake in the suggestions: TypeError",
  ]);
});

test("the report keeps the last lines only, and closing clears them", (t) => {
  open(t);
  for (let i = 0; i < 50; i++)
    note(i % 2 ? "disconnected" : "notConnected", {});
  assert.equal(lastLines().length, 40);
  openLog({ info() {}, warn() {} }).dispose();
  assert.deepEqual(lastLines(), []);
});

test("a step says how long it took and why it failed, and still fails", async (t) => {
  const written = open(t);
  assert.equal(await timed("connect", async () => 7), 7);
  assert.match(written[0], /^info The connection was ready after \d+ ms$/);

  // Closing a prompt also ends a sign-in without an error.
  await timed("sign in", async () => undefined);
  assert.equal(written.length, 1);

  const failure = Object.assign(new Error("private"), { code: "ENOTFOUND" });
  await assert.rejects(
    timed("connect", () => Promise.reject(failure)),
    failure,
  );
  assert.match(written[1], /^warn Could not connect: ENOTFOUND, after \d+ ms$/);
  await assert.rejects(
    timed("sign in", () => Promise.reject(failure), AbortSignal.abort()),
  );
  assert.match(written[2], /^warn Could not sign in: cancelled/);
});

test("the log knows every capability Spook can answer with", async () => {
  const source = await readFile(
    new URL(
      "../../custom_components/spook/ectoplasms/spook/editor/capabilities.py",
      import.meta.url,
    ),
    "utf8",
  );
  const start = source.indexOf("_NEEDS: ");
  const body = source.slice(start, source.indexOf("\n}\n", start));
  const names = [...body.matchAll(/"([a-z]+\.[a-z_]+)"/g)].map(([, id]) => id);
  assert.ok(names.length > 40);
  assert.deepEqual([...new Set(names)].sort(), [...capabilityNames].sort());
});
