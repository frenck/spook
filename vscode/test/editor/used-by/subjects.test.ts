import assert from "node:assert/strict";
import test from "node:test";

import { sections } from "../../../src/editor/configuration/sections.ts";
import { configurationIndex } from "../../../src/editor/navigation/configuration-symbols.ts";
import {
  blueprintPlace,
  blueprintSubject,
  macroSubjects,
  scriptSubject,
  scriptSubjects,
  type Subject,
} from "../../../src/editor/used-by/subjects.ts";

function asks({ contract }: Subject) {
  return contract?.asks.map(
    ({ name, required }) => name + (required ? "!" : ""),
  );
}

function written(text: string, subject: Subject, name: string) {
  const { start, end } = subject.spanOf(name);
  return text.slice(start, end);
}

test("a script in its own editor asks for its fields", () => {
  const text = `alias: Hall
fields:
  room:
    required: true
  level: {}
sequence: []
`;
  const subject = scriptSubject("hall", text);
  assert.deepEqual(asks(subject), ["room!", "level"]);
  assert.equal(subject.at, 0);
  assert.equal(written(text, subject, "level"), "level");
  assert.equal(written(text, subject, "gone"), "fields");
  assert.equal(
    written(
      "alias: Hall\nsequence: []\n",
      scriptSubject("hall", "alias: Hall\nsequence: []\n"),
      "gone",
    ),
    "alias:",
  );
});

test("halfway a word, nobody knows what a script asks", () => {
  assert.equal(
    scriptSubject("hall", "fields:\n  room: {\nsequence: []").contract,
    undefined,
  );
});

test("every script in a file has a line of its own", () => {
  const text = `hall:
  alias: Hall light
  fields:
    room:
      required: true
  sequence: []
attic:
  sequence: []
`;
  const subjects = scriptSubjects(
    configurationIndex(text, "script", "scripts.yaml", false).symbols,
    sections(text, "script"),
  );
  assert.deepEqual(
    subjects.map((subject) => [
      subject.id,
      text.slice(0, subject.at).split("\n").length,
      asks(subject),
    ]),
    [
      ["hall", 1, ["room!"]],
      ["attic", 7, []],
    ],
  );
  assert.equal(written(text, subjects[0], "room"), "room");
  assert.equal(written(text, subjects[0], "gone"), "fields");
});

test("a script finds its part without looking through all the others", () => {
  const looks = (scripts: number) => {
    let looked = 0;
    const rows = Array.from({ length: scripts }, (_, index) => index);
    const symbols = rows.map((index) => ({
      kind: "script" as const,
      id: "script.test_" + index,
      name: "Test " + index,
      start: 100 * index,
      end: 100 * index + 90,
    }));
    const parts = rows.map((index) => ({
      kind: "script" as const,
      get start() {
        looked++;
        return 100 * index + 10;
      },
      end: 100 * index + 90,
      text: `fields:\n  room_${index}: {}\nsequence: []\n`,
    }));

    // The parts of packages are not always from top to bottom.
    const subjects = scriptSubjects(symbols, parts.reverse());
    assert.deepEqual(
      subjects.map(asks),
      rows.map((index) => ["room_" + index]),
    );
    return looked;
  };
  assert.ok(looks(1000) < 20 * looks(100));
});

test("a blueprint asks for the inputs without a default", () => {
  const text = `blueprint:
  name: Motion
  domain: automation
  input:
    motion:
      name: Motion
    wait:
      default: 5
`;
  const subject = blueprintSubject("blueprints/automation/a/b.yaml", text);
  assert.ok(subject);
  assert.deepEqual(asks(subject), ["motion!", "wait"]);
  assert.equal(written(text, subject, "gone"), "input");
  assert.deepEqual(blueprintPlace(subject.id), {
    domain: "automation",
    path: "a/b.yaml",
  });
  assert.equal(blueprintSubject("packages/b.yaml", text), undefined);
});

test("a macro asks for the arguments without a default", () => {
  const text = "{% macro hi(name, wait=1) %}{{ varargs }}{% endmacro %}";
  const [subject] = macroSubjects(text);
  assert.deepEqual(asks(subject), ["name!", "wait"]);
  assert.equal(subject.contract?.anyPosition, true);
  assert.equal(written(text, subject, "wait"), "wait");
  assert.equal(written(text, subject, "gone"), "hi");
});
