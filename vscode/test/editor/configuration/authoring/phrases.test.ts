import assert from "node:assert/strict";
import test from "node:test";

import {
  phraseContext,
  phraseDeclarations,
  phraseOptions,
} from "../../../../src/editor/configuration/authoring/phrases.ts";

const source = `# 👻
lists:
  'room':
    values:
      - in: "<area> hallway"
        out: "{unspoken}"
        metadata: {note: "<private>"}
expansion_rules:
  "area": "in {room}"
intents:
  Light:
    data:
      - sentences:
          - 'Turn on 👻 {lamp:target} <please>'
        lists:
          lamp:
            values:
              - in: "the {room} lamp"
        expansion_rules:
          please: "<area> please"
        slots: {target: "{fixed}"}
      - sentences: ["<other> {device}"]
        lists: {device: {wildcard: true}}
        expansion_rules: {other: "switch"}
`.replaceAll("\n", "\r\n");

function names(items: { kind: string; name: string }[]) {
  return items.map(({ kind, name }) => kind + ":" + name).sort();
}

test("global declarations point inside the original quoted YAML keys", () => {
  const declarations = phraseDeclarations(source);
  assert.deepEqual(names(declarations), ["list:room", "rule:area"]);
  for (const { name, line, column, length, detail } of declarations) {
    assert.equal(line, name === "room" ? 2 : 8);
    assert.equal(column, 3);
    assert.equal(
      source.split("\r\n")[line].slice(column, column + length),
      name,
    );
    assert.ok(detail);
  }
});

test("sentence tokens preserve source offsets and only see their own intent data group", () => {
  const start = source.indexOf("lamp:target");
  const result = phraseContext(source, start + 2);
  assert.ok(result);
  const { global, local, ...token } = result;
  assert.deepEqual(token, {
    kind: "list",
    name: "lamp",
    start,
    end: start + 4,
    closed: true,
  });
  assert.deepEqual(names(global), ["list:room", "rule:area"]);
  assert.deepEqual(names(local), ["list:lamp", "rule:please"]);
  assert.equal(phraseContext(source, source.indexOf(":target") + 2), undefined);
  const sibling = phraseContext(source, source.indexOf("<other>") + 1);
  assert.ok(sibling);
  assert.deepEqual(names(sibling.local), ["list:device", "rule:other"]);
});

test("slot list inputs and expansion rules see vocabulary from their own scope", () => {
  for (const [phrase, name, local] of [
    ["<area> hallway", "area", false],
    ["in {room}", "room", false],
    ["the {room} lamp", "room", true],
    ["<area> please", "area", true],
  ] as const) {
    const start = source.indexOf(phrase) + phrase.indexOf(name);
    const result = phraseContext(source, start + 1);
    assert.ok(result, phrase);
    assert.equal(result.kind, name === "area" ? "rule" : "list");
    assert.equal(source.slice(result.start, result.end), name);
    assert.deepEqual(names(result.global), ["list:room", "rule:area"]);
    assert.deepEqual(
      names(result.local),
      local ? ["list:lamp", "rule:please"] : [],
    );
  }
});

test("unfinished references end before the YAML quote", () => {
  const text = source.replace("<please>", "<pl");
  const end = text.indexOf("<pl") + 3;
  const result = phraseContext(text, end);
  assert.ok(result);
  assert.equal(result.closed, false);
  assert.equal(result.end, end);
  assert.equal(result.name, "pl");
});

test("ignore output values, metadata, slots, comments and unrelated YAML", () => {
  const text = source + '# "<comment>"\r\n';
  for (const name of ["unspoken", "private", "fixed", "comment"])
    assert.equal(phraseContext(text, text.indexOf(name) + 1), undefined, name);
  for (const other of [
    'sentences: ["{lamp}"]',
    'sequence:\n  - data: {sentences: ["{lamp}"]}',
    'metadata:\n  expansion_rules: {fake: "{lamp}"}',
  ]) {
    assert.equal(phraseContext(other, other.indexOf("lamp") + 1), undefined);
    assert.deepEqual(phraseDeclarations(other), []);
  }
});

test("intent lists override runtime lists and shared names stay distinct from rules", () => {
  const text = source.replaceAll("lamp", "area");
  const sibling = {
    path: "shared.yaml",
    declarations: phraseDeclarations(
      "lists: {area: {}, room: {}, name: {}}\nexpansion_rules: {room: go}",
    ),
  };
  function at(part: string) {
    const context = phraseContext(text, text.indexOf(part) + 2);
    assert.ok(context);
    return phraseOptions(context, "current.yaml", [sibling]);
  }
  const lists = at("{area:target}");
  assert.deepEqual(
    lists.get("room")?.sources.map((row) => row.path),
    ["current.yaml", "shared.yaml"],
  );
  assert.deepEqual(
    lists.get("area")?.sources.map((row) => row.path),
    ["current.yaml"],
  );
  assert.deepEqual(lists.get("name")?.sources, []);
  assert.equal(lists.has("device"), false);
  assert.deepEqual(at("{device}").get("area")?.sources, []);
  const rules = at("<please>");
  assert.deepEqual(
    rules.get("room")?.sources.map((row) => row.path),
    ["shared.yaml"],
  );
  assert.equal(rules.has("floor"), false);
});

test("double quoted YAML decodes escapes before Assist reads delimiters", () => {
  const text = 'expansion_rules:\n  greet: "\\\\{literal} \\\\\\\\{actual}"';
  assert.equal(phraseContext(text, text.indexOf("literal")), undefined);
  const ref = phraseContext(text, text.indexOf("actual"));
  assert.ok(ref);
  assert.equal(text.slice(ref.start, ref.end), "actual");
});
