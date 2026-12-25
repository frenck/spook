import assert from "node:assert/strict";
import test from "node:test";

import {
  needed,
  savedFiles,
} from "../../../src/editor/operations/saved-files.ts";
import type { Parts, Way } from "../../../src/editor/operations/saved-parts.ts";

const parts = (...found: [string, Way, string][]): Parts =>
  new Map(found.map(([key, way, says]) => [key, { way, says }]));
const script = (says: string) => parts(["script", "script.reload", says]);
const only = (service: Way) => (way: Way) => way === service;

test("going back to what was read is nothing to tell", () => {
  const files = savedFiles();
  files.save("a", script("1"), script("2"));
  files.save("a", script("2"), script("3"));
  assert.deepEqual([...files.ways()], ["script.reload"]);

  files.save("a", script("3"), script("1"));
  assert.deepEqual([...files.ways()], []);
  assert.deepEqual(files.keys(), []);
});

test("a save during a reload stays", () => {
  const files = savedFiles();
  files.save("a", script("1"), script("2"));
  const done = files.reading(only("script.reload"));
  files.save("a", script("2"), script("3"));
  done();
  assert.deepEqual([...files.ways()], ["script.reload"]);
});

test("going back during a reload is something to tell once it is done", () => {
  const files = savedFiles();
  const start = () => {
    files.clear();
    files.save("a", script("1"), script("2"));
    const done = files.reading(only("script.reload"));
    files.save("a", script("2"), script("1"));
    assert.deepEqual([[...files.ways()], files.keys()], [[], []]);
    return done;
  };
  start()();
  assert.deepEqual([...files.ways()], ["script.reload"]);
  // It read nothing, so the file is what Home Assistant has.
  start()(false);
  assert.deepEqual([...files.ways()], []);

  // A reload of something else did not take it either.
  files.save("a", script("1"), script("2"));
  const other = files.reading(only("automation.reload"));
  files.save("a", script("2"), script("1"));
  other();
  assert.deepEqual(files.keys(), []);

  // Dismissed, or another home. An answer from before is about nothing now.
  const late = start();
  files.clear();
  files.save("a", script("1"), script("3"));
  late();
  files.save("a", script("3"), script("1"));
  assert.deepEqual(files.keys(), []);
});

test("a reload only takes its own part of a file", () => {
  const files = savedFiles();
  const both = (says: string) =>
    parts(
      ["script", "script.reload", says],
      ["automation", "automation.reload", says],
    );
  files.save("a", both("1"), both("2"));
  files.reading(only("script.reload"))();
  assert.deepEqual([...files.ways()], ["automation.reload"]);
  files.reading(only("automation.reload"))();
  assert.deepEqual(files.keys(), []);
});

test("a removed part is read by its reload too", () => {
  const files = savedFiles();
  files.save("a", script("1"), new Map());
  assert.deepEqual([...files.ways()], ["script.reload"]);
  files.reading(only("script.reload"))();
  assert.deepEqual(files.keys(), []);
});

test("an error offers no reload, and says what is left once it is fixed", () => {
  const files = savedFiles();
  files.save("b", script("1"), script("2"));
  files.save("a", script("1"), script("2"));
  files.save("a", script("2"), undefined);
  assert.equal(files.broken(), "a");

  // Home Assistant could not read them because of the error either.
  files.reading(() => true)();
  files.save("a", undefined, script("2"));
  assert.equal(files.broken(), undefined);
  assert.deepEqual([...files.ways()], ["script.reload"]);
  assert.deepEqual(files.keys(), ["b", "a"]);
});

test("without the version from before nobody knows which part changed", () => {
  const files = savedFiles();
  files.save(
    "a",
    undefined,
    parts(["script", "script.reload", "1"], ["x", "restart", "1"]),
  );
  assert.deepEqual([...files.ways()], ["unknown"]);
  files.reading(only("script.reload"))();
  assert.deepEqual([...files.ways()], ["unknown"]);
  files.reading((way) => way === "script.reload" || way === "unknown")();
  assert.deepEqual(files.keys(), []);
});

test("a restart goes before a reload, and unknown is a choice", () => {
  const offered = new Set(["script.reload"]);
  const need = (...ways: Way[]) => needed(new Set(ways), offered);
  assert.equal(need(), undefined);
  assert.deepEqual(need("script.reload"), {
    kind: "reload",
    services: ["script.reload"],
  });
  assert.deepEqual(need("script.reload", "restart"), { kind: "restart" });
  assert.deepEqual(need("script.reload", "unknown"), { kind: "either" });
  // An integration without a reload only starts with the home.
  assert.deepEqual(need("knx.reload"), { kind: "restart" });
  // The home did not say what it offers.
  assert.deepEqual(needed(new Set<Way>(["script.reload"]), undefined), {
    kind: "either",
  });
});
