import assert from "node:assert/strict";
import test from "node:test";

import type { Diagnostic, Position, TextDocument } from "vscode";

import { indexNodes } from "../../../src/editor/outline/nodes.ts";
import { problemGroup } from "../../../src/editor/outline/problems.ts";

const doc = {
  uri: { scheme: "file" },
  offsetAt: ({ line, character }: Position) => line * 10 + character,
} as TextDocument;

const section = {
  start: 10,
  text: "123456789\n".repeat(4),
  current: () => true,
};

function problem(
  line: number,
  message: string,
  severity = 0,
  source = "Spook",
) {
  return {
    source,
    message,
    severity,
    range: {
      start: { line, character: 2 },
      end: { line, character: 6 },
    },
  } as Diagnostic;
}

test("only Spook errors and warnings from the selected section appear", () => {
  const ignored = [
    problem(0, "Previous automation"),
    problem(5, "Next automation"),
    problem(1, "Other provider", 0, "YAML"),
    problem(2, "Unrelated source", 0, "Spooky"),
    problem(3, "Information", 2),
    problem(4, "Hint", 3),
  ];
  assert.equal(problemGroup(doc, section, ignored), undefined);
  const group = problemGroup(doc, section, [
    ...ignored,
    problem(1, "Unknown entity", 1),
    problem(4, "Unknown variable", 1, "Spook templates"),
    problem(3, "Missing input"),
    problem(2, "Unsupported field", 1),
    problem(2, "Unsupported field"),
  ]);
  assert.ok(group);
  assert.equal(group.label, "Problems");
  assert.equal(group.description, "4");
  assert.deepEqual(
    group.children.map(({ label, description, icon }) => [
      label,
      description,
      icon,
    ]),
    [
      ["Unsupported field", "Line 3", "error"],
      ["Missing input", "Line 4", "error"],
      ["Unknown entity", "Line 2", "warning"],
      ["Unknown variable", "Line 5", "warning"],
    ],
  );
  const { places, entities } = indexNodes([group]);
  assert.deepEqual(places.get(group.children[0].id), { start: 22, end: 26 });
  assert.deepEqual(entities, []);
});

test("stable row IDs distinguish findings at the same span across refreshes", () => {
  const first = problem(3, "First");
  const second = problem(3, "Second");
  const group = problemGroup(doc, section, [first, second]);
  const next = problemGroup(doc, section, [second, first, problem(1, "New")]);
  assert.ok(group && next);
  assert.equal(indexNodes([group]).places.size, 2);
  assert.deepEqual(next.children.slice(1), group.children);
});

test("the expanded group limits rows after sorting and keeps messages on one line", () => {
  const warnings = Array.from({ length: 60 }, (_, i) =>
    problem(1, String(i), 1),
  );
  const group = problemGroup(doc, section, [
    ...warnings,
    problem(4, "Error\n  $(play) " + "x".repeat(250)),
  ]);
  assert.ok(group);
  assert.equal(group.description, "50 of 61");
  assert.equal(group.children.length, 50);
  const [first] = group.children;
  assert.equal(first.icon, "error");
  assert.match(first.label, /^Error ＄\(play\) x+…$/);
  assert.equal(first.label.length, 160);
});

test("Home Assistant validation errors belong only to managed drafts", () => {
  const issues = [problem(1, "Invalid action", 0, "Home Assistant")];
  assert.equal(problemGroup(doc, section, issues), undefined);
  const draft = { ...doc, uri: { scheme: "spook" } } as TextDocument;
  const source = { ...section, start: 0 };
  const group = problemGroup(draft, source, issues);
  assert.equal(group?.children[0].label, "Invalid action");
});
