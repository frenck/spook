import assert from "node:assert/strict";
import test from "node:test";

import { blueprintIssues } from "../../../src/editor/blueprints/issues.ts";

const path = "home/lights.yaml";
const installed = [
  {
    name: "Motion lights",
    path,
    inputs: [
      { id: "lamp", name: "Lamp", required: true },
      { id: "on", name: "On", required: true, section: "Motion" },
      { id: "delay", name: "Delay", required: false, default: 0 },
      { id: "optional", name: "Optional", required: false },
    ],
  },
];
const header = `use_blueprint:\n  path: ${path}`;

test("missing inputs point to the owner and share one verified insertion", () => {
  for (const [text, key, expected] of [
    [
      header + " # keep",
      "use_blueprint",
      header + ' # keep\n  input:\n    lamp: \n    "on": ',
    ],
    [
      header + "\n  input: # keep\n      delay: 0\n",
      "input",
      header +
        '\n  input: # keep\n      lamp: \n      "on": \n      delay: 0\n',
    ],
  ]) {
    const source = text.replaceAll("\n", "\r\n");
    const issues = blueprintIssues(source, installed);
    assert.equal(issues.length, 2);
    for (const issue of issues) {
      assert.equal(issue.code, "blueprint.missing_input");
      assert.equal(source.slice(issue.start, issue.end), key);
    }
    const fixes = issues.flatMap((issue) => issue.fix ?? []);
    assert.equal(fixes.length, 1);
    const { start, end, text: insert } = fixes[0];
    const updated = source.slice(0, start) + insert + source.slice(end);
    assert.equal(updated, expected.replaceAll("\n", "\r\n"));
    assert.deepEqual(blueprintIssues(updated, installed), []);
  }
});

test("expand only an empty block input map and preserve surrounding YAML", () => {
  for (const eol of ["\n", "\r\n"]) {
    for (const [value, comment, tail] of [
      [" {}", "", ""],
      ["   { }", "  # keep {}", "\n  # still here\nmode: single\n"],
    ]) {
      const prefix = header + "\n  input:";
      const source = (prefix + value + comment + tail).replaceAll("\n", eol);
      const fixes = blueprintIssues(source, installed).flatMap(
        (issue) => issue.fix ?? [],
      );
      assert.equal(fixes.length, 1);
      const { start, end, text } = fixes[0];
      assert.equal(source.slice(start, end), value + comment);
      const updated = source.slice(0, start) + text + source.slice(end);
      assert.equal(
        updated,
        (prefix + comment + '\n    lamp: \n    "on": ' + tail).replaceAll(
          "\n",
          eol,
        ),
      );
      assert.deepEqual(blueprintIssues(updated, installed), []);
    }
  }
});

test("unknown keys point to their own names, leaving selector values alone", () => {
  const text =
    header + '\n  input:\n    lamp: anything\n    "on": false\n    unknown: 12';
  const issues = blueprintIssues(text, installed);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].code, "blueprint.unknown_input");
  assert.equal(text.slice(issues[0].start, issues[0].end), "unknown");
  assert.equal(issues[0].fix, undefined);
});

test("diagnose flow and null inputs without unsafe changes", () => {
  for (const text of [
    `use_blueprint: {path: ${path}}`,
    `use_blueprint: {path: ${path}, input: {}}`,
    header + "\n  input: &values {}",
    header + "\n  input: {delay: 0}",
    header + "\n  input: null",
  ]) {
    const issues = blueprintIssues(text, installed);
    assert.equal(issues.length, 2);
    assert.ok(issues.every((issue) => !issue.fix));
  }
});

test("stay silent for unavailable definitions, lookalikes and invalid YAML", () => {
  for (const text of [
    header.replace(path, "other.yaml"),
    header + "\n  input: [",
    header + "\n  input: {}\n  input: {}",
    "data:\n  use_blueprint:\n    path: " + path,
    header + "\n  input: *other",
  ]) {
    assert.deepEqual(blueprintIssues(text, installed), []);
  }
});
