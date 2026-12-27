import assert from "node:assert/strict";
import test from "node:test";

import {
  entryAt,
  headerOf,
  inHomeAssistantLog,
} from "../../../src/editor/logs/log-lines.ts";
import { headerLine, largeLog } from "./large-log.ts";

test("knows how Home Assistant starts an entry, in every version of it", () => {
  const same = {
    level: "ERROR",
    logger: "homeassistant.core",
    message: "Oh (no) [x]",
  };
  const end = "ERROR (MainThread) [homeassistant.core] Oh (no) [x]";
  for (const [start, time] of [
    ["2026-12-26 10:00:00.123+01:00", "2026-12-26T10:00:00.123+01:00"],
    ["2026-12-26 10:00:00.123", "2026-12-26T10:00:00.123"],
    ["2026-12-26 10:00:00", "2026-12-26T10:00:00"],
  ])
    assert.deepEqual(headerOf(`${start} ${end}`), { time, ...same });

  // For a terminal, and with the name Python gives to a thread.
  const colored = `\u001b[31m2026-12-26 10:00:00.123 ${end}\u001b[0m`;
  assert.equal(headerOf(colored)?.message, same.message);
  const thread = "2026-12-26 10:00:00 INFO (Thread-5 (_run)) [a.b] Hello";
  assert.equal(headerOf(thread)?.logger, "a.b");

  for (const other of [
    "",
    '  File "/config/x.py", line 1, in x',
    "26-Dec 10:00:00 ERROR something",
    "2026-12-26 10:00:00 ERROR no logger here",
    "Error on 2026-12-26 10:00:00 ERROR (MainThread) [a] x",
  ])
    assert.equal(headerOf(other), undefined, other);
});

test("an entry has every line up to the next one", () => {
  const log = largeLog([
    headerLine("First"),
    headerLine("Second"),
    "Traceback (most recent call last):",
    "KeyError: 'x'",
    "",
    headerLine("Third"),
  ]);
  for (const line of [1, 2, 3, 4])
    assert.equal(
      entryAt(log, line)?.message,
      "Second\nTraceback (most recent call last):\nKeyError: 'x'",
    );
  assert.equal(entryAt(log, 5)?.message, "Third");
  assert.equal(entryAt(largeLog(["loose", headerLine("x")]), 0), undefined);
});

test("reads at most 400 lines each way, and 2,000 characters of each", () => {
  const long = "x".repeat(100_000);
  const lines = Array.from({ length: 50_000 }, () => long);
  const nowhere = largeLog(lines);
  assert.equal(entryAt(nowhere, 25_000), undefined);
  assert.equal(nowhere.read.length, 401);
  assert.equal(inHomeAssistantLog(nowhere, 25_000), false);
  assert.equal(nowhere.read.length, 802);

  lines[24_600] = headerLine("Long");
  const log = largeLog(lines);
  const entry = entryAt(log, 25_000);
  assert.equal(log.read.length, 801);
  assert.equal(entry?.message.length, "Long".length + 800 * 2001);
  assert.equal(inHomeAssistantLog(log, 25_000), true);
});

test("a log of something else is none of Home Assistant, whatever it is called", () => {
  const other = largeLog(['[10:00] in "/config/a.yaml", line 1', "light.hall"]);
  assert.equal(inHomeAssistantLog(other, 1), false);

  const crash = largeLog([
    "Fatal Python error: Segmentation fault",
    "",
    "Current thread 0x00007f (most recent call first):",
    '  File "/config/custom_components/a/b.py", line 1 in c',
  ]);
  assert.equal(inHomeAssistantLog(crash, 3), true);
});
