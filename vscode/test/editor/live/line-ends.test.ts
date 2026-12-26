import assert from "node:assert/strict";
import test from "node:test";

import type { TextDocument } from "vscode";

import { lineEnds } from "../../../src/editor/live/line-ends.ts";

const hall = {} as TextDocument;
const kitchen = {} as TextDocument;

test("a problem goes before a live answer, and that before a name", () => {
  const ends = lineEnds();
  ends.claim(hall, "live", [2, 5]);
  ends.claim(hall, "problem", [2]);
  assert.equal(ends.free(hall, "problem", 2), true);
  assert.equal(ends.free(hall, "live", 2), false);
  assert.equal(ends.free(hall, "live", 5), true);
  assert.equal(ends.free(hall, "name", 5), false);
  assert.equal(ends.free(hall, "name", 6), true);
  assert.equal(ends.free(kitchen, "name", 2), true);
});

test("only who comes after hears of a change, and only when there is one", () => {
  const ends = lineEnds();
  const heard: string[] = [];
  ends.onDidChange("live", () => heard.push("live"));
  ends.onDidChange("name", () => heard.push("name"));

  ends.claim(hall, "problem", []);
  assert.deepEqual(heard, []);
  ends.claim(hall, "problem", [1]);
  assert.deepEqual(heard.splice(0), ["live", "name"]);
  ends.claim(hall, "problem", [1]);
  assert.deepEqual(heard, []);
  ends.claim(hall, "live", [3]);
  assert.deepEqual(heard.splice(0), ["name"]);
  ends.claim(hall, "problem", []);
  assert.deepEqual(heard, ["live", "name"]);
});
