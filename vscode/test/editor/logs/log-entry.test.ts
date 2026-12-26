import assert from "node:assert/strict";
import test from "node:test";

import type { LogEntry } from "../../../src/editor/diagnostics/diagnostics-model.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { headerLine } from "./large-log.ts";

fakeVscode();
const { parseLogs } =
  await import("../../../src/editor/diagnostics/diagnostics-model.ts");
const { isSameError, lineOfError } =
  await import("../../../src/editor/logs/log-entry.ts");

const raisedAt = (line: number) => `Traceback (most recent call last):
  File "/usr/src/homeassistant/homeassistant/core.py", line 1, in run
    await job()
  File "/usr/src/homeassistant/homeassistant/components/hue/light.py", line ${line}, in setup
    raise KeyError(name)
KeyError: 'hall'`;

function errorOf(message: string, exception = ""): LogEntry {
  const name = "homeassistant.components.hue";
  const listed = { name, level: "ERROR", message: [message], exception };
  return parseLogs([listed])![0];
}

test("the same words from another place are another error", () => {
  const here = errorOf("Login failed", raisedAt(7));
  assert.ok(isSameError(here, errorOf("Login failed", raisedAt(7))));
  assert.ok(!isSameError(here, errorOf("Login failed", raisedAt(9))));
  assert.ok(!isSameError(here, errorOf("Login failed")));
  // Without a traceback, a log does not say where it was.
  assert.ok(isSameError(errorOf("Login failed"), errorOf("Login failed")));

  const log = [7, 9].map(
    (line) => headerLine("Login failed") + "\n" + raisedAt(line),
  );
  assert.equal(lineOfError(log.join("\n"), here), 0);
});

test("finds an error by how it starts, also when that is not the first line of it", () => {
  for (const [message, exception] of [
    ["Login failed for token=abcdef0123456789\nand again", ""],
    ["  Between spaces  ", ""],
    ["\nOn the next line", ""],
    // What a callback logs: the traceback is all there is.
    [raisedAt(7), ""],
    ["Login failed", raisedAt(7)],
  ]) {
    const text = [headerLine(message), exception].filter(Boolean).join("\n");
    const log = [headerLine("Other"), text, headerLine("Other")].join("\n");
    assert.equal(lineOfError(log, errorOf(message, exception)), 1, message);
  }
});

test("in a long log, only what starts the same is looked at", () => {
  let compared = 0;
  const wanted = errorOf("Login failed", raisedAt(7));
  const error = {
    ...wanted,
    get exception() {
      compared++;
      return wanted.exception;
    },
  };
  const others = Array.from(
    { length: 20_000 },
    (_, index) => headerLine("Timeout " + index) + "\n" + raisedAt(7),
  );
  const log = [headerLine("Login failed"), raisedAt(7), ...others].join("\n");
  assert.equal(lineOfError(log, error), 0);
  assert.equal(compared, 1);
});
