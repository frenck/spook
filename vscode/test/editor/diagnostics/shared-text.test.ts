import assert from "node:assert/strict";
import test from "node:test";

import {
  copilotText,
  plainForChat,
  reportText,
} from "../../../src/editor/diagnostics/shared-text.ts";
import { useDutch } from "../../dutch.ts";
import { integrations, placed } from "./fixtures.ts";

const known = await integrations();
const foo = known.get("foo")!;

function entryWith(message: string, exception = "") {
  return placed(
    [
      {
        name: "custom_components.foo.sensor",
        level: "ERROR",
        message: [message, "It broke again"],
        exception,
        count: 2,
        first_occurred: 1766130000,
        timestamp: 1766138400,
        source: ["custom_components/foo/sensor.py", 7],
      },
    ],
    known,
  )[0];
}

const frames = (count: number, from = 1) =>
  Array.from(
    { length: count },
    (_, index) =>
      `  File "/config/custom_components/foo/a.py", line ${from + index}, in b\n    c()`,
  );

test("a report has everything, in English, without what is private", (context) => {
  useDutch(context);
  const entry = entryWith(
    "No answer from 192.168.1.20, password=hunter2",
    [
      "Traceback (most recent call last):",
      ...frames(20),
      "TimeoutError: AA:BB:CC:DD:EE:FF with firmware 3.4.5.6",
    ].join("\n"),
  );
  const text = reportText(entry, [foo], "2026.12.1");
  assert.ok(
    text.startsWith(`Home Assistant: 2026.12.1
Integration: Foo (foo), custom, version 1.2.3
Level: ERROR
Logger: custom_components.foo.sensor
Source: custom_components/foo/sensor.py:7
Occurrences: 2
First: 2025-12-19 07:40:00 UTC
Last: 2025-12-19 10:00:00 UTC

No answer from [IP address], password=[redacted]
It broke again

Traceback (most recent call last):
`),
  );
  assert.ok(
    text.endsWith("TimeoutError: [MAC address] with firmware 3.4.5.6\n"),
  );
  assert.equal(text.split("  File ").length - 1, 20);
});

test("Copilot gets the first and last frames, and how many are left out", () => {
  const cause = "KeyError: 'the first cause'";
  const text = copilotText(
    entryWith(
      "It broke",
      [
        "Traceback (most recent call last):",
        ...frames(8),
        cause,
        "",
        "The above exception was the direct cause of the following exception:",
        "",
        "Traceback (most recent call last):",
        ...frames(12, 9),
        "ValueError: no",
      ].join("\n"),
    ),
    [foo],
    undefined,
  );
  assert.match(text, /^Home Assistant: unknown\nIntegration: Foo \(foo\), /);
  assert.deepEqual(
    [...text.matchAll(/line (\d+)/g)].map(([, line]) => Number(line)),
    [1, 2, 3, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
  );
  assert.match(text, /line 3, in b\n {4}c\(\)\n {2}… 7 frames left out\n/);
  assert.ok(text.includes(cause));
  assert.ok(text.endsWith("ValueError: no"));
  assert.doesNotMatch(text, /again|Occurrences/);
});

test("long lines of code lose their end before a frame goes", () => {
  const lines = (count: number, length: number) =>
    [
      "Traceback (most recent call last):",
      ...frames(count).map((frame) => frame + "#".repeat(length)),
      "ValueError: the end",
    ].join("\n");
  // How many frames are there, and how many it says are left out.
  const counted = (text: string) => [
    text.split('  File "').length - 1,
    Number(/^ {2}… (\d+) frames left out$/m.exec(text)?.[1]),
  ];

  for (const [count, length] of [
    [20, 1000],
    [20, 80],
    [500, 0],
    [500, 1000],
  ]) {
    const entry = entryWith("It broke", lines(count, length));
    const text = copilotText(entry, [foo], undefined);
    assert.deepEqual(counted(text), [13, count - 13], `${count}, ${length}`);
    assert.match(text, /ValueError: the end$/);
  }

  // The page and the report have more room, and count what does not fit too.
  const entry = entryWith("It broke", lines(500, 1000));
  const [shown, leftOut] = counted(reportText(entry, [foo], undefined));
  assert.equal(shown + leftOut, 500);
});

test("a short traceback goes to Copilot as it is", () => {
  const exception = ["Traceback:", ...frames(13), "ValueError: no"].join("\n");
  const text = copilotText(entryWith("It broke", exception), [foo], "1");
  assert.ok(text.endsWith("\nIt broke\n\n" + exception));
});

test("the text for Copilot is at most 6,000 characters in its quotes", () => {
  const strange = '"\\\n'.repeat(3000);
  const text = copilotText(
    entryWith(strange, strange + "\nValueError: the end"),
    [foo],
    "2026.12.1",
  );
  const { length } = JSON.stringify(text);
  assert.ok(length <= 6000, String(length));
  assert.ok(length > 5000, String(length));
  assert.match(text, /^Home Assistant: 2026\.12\.1\n/);
  assert.match(text, /the end$/);
});

test("a name cannot call a file, a tool or an agent of Chat", () => {
  const name = "Lamp #file:secrets.yaml @workspace";
  const text = copilotText(
    entryWith("It broke at https://example.org/#file"),
    [{ ...foo, name }],
    undefined,
  );
  assert.doesNotMatch(text, /[#@]|https/);
  assert.match(text, /Integration: Lamp ＃file:secrets\.yaml ＠workspace/);
  assert.match(text, /It broke at \[URL\]$/);
});

test("a very long logger takes no time", () => {
  const entry = { ...entryWith("It broke"), logger: "a.".repeat(50_000) };
  const start = performance.now();
  copilotText(entry, [foo], undefined);
  plainForChat("a.".repeat(50_000));
  assert.ok(performance.now() - start < 1000);
});

test("the name of an integration loses what is private too", () => {
  const named = [{ ...foo, name: "Foo 192.168.1.5" }];
  assert.match(
    reportText(entryWith("It broke"), named, undefined),
    /Integration: Foo \[IP address\] \(foo\)/,
  );
});

test("without being sure, every integration it can be is named", () => {
  const text = copilotText(
    entryWith("It broke"),
    [foo, known.get("hue")!, known.get("eufy")!],
    undefined,
  );
  assert.match(
    text,
    /Integration: Foo \(foo\), custom, version 1\.2\.3, or Philips Hue \(hue\), built-in, or Eufy \(eufy\), custom, replaces the built-in one, version 1\.2\.3\n/,
  );
  assert.match(
    copilotText(entryWith("It broke"), [], undefined),
    /Integration: unknown\n/,
  );
});
