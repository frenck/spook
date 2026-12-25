import assert from "node:assert/strict";
import test from "node:test";

import { shareRepeated } from "../../../../src/editor/yaml/anchors/share.ts";

function share(marked: string) {
  const at = marked.indexOf("¦");
  return shareRepeated(marked.replace("¦", ""), at);
}

test("repeated YAML gets an anchor, named after its key", () => {
  assert.deepEqual(
    share(
      "a:\n  target:\n    entity_id: x\n    b: 1\nb:\n  target:¦\n    entity_id: x\n    b: 1\nc:\n  - b: 1\n    entity_id: x\nd: {entity_id: x, b: 1}\n",
    ),
    {
      name: "target",
      count: 3,
      text: "a:\n  target: &target\n    entity_id: x\n    b: 1\nb:\n  target: *target\nc:\n  - *target\nd: *target\n",
    },
  );
});

test("an anchor behind a dash holds the whole row", () => {
  assert.equal(
    share("- a: 1¦\n  b: 2\n- a: 1\n  b: 2\n")?.text,
    "- &shared\n  a: 1\n  b: 2\n- *shared\n",
  );
});

test("use an anchor that is there, and never a name that is taken", () => {
  assert.equal(
    share("x: &q [1, 2]\ny: [1, 2¦]\n")?.text,
    "x: &q [1, 2]\ny: *q\n",
  );
  assert.equal(share("z: &x 1\nx: [1, 2¦]\ny: [1, 2]\n")?.name, "x_2");
});

test("leave alone what is small, different or has comments", () => {
  for (const text of [
    "a: [1¦]\nb: [1]\n",
    "a: [1, 2¦]\nb: [2, 1]\n",
    'a: [on, 2¦]\nb: ["on", 2]\n',
    "a:¦\n  b: 1\n  c: 2\nd:\n  b: 1 # why\n  c: 2\n",
    "a: {{ x¦ }}\n",
  ])
    assert.equal(share(text), undefined, text);
});

test("a deeply nested value is compared without writing it out", () => {
  const deep = (indent: string) =>
    Array.from({ length: 60 }, (_, at) => indent + "  ".repeat(at) + "k:\n");
  const value = (indent: string) =>
    deep(indent).join("") + indent + "  ".repeat(60) + "l: [1, 2]\n";
  const text = "a:\n" + value("  ") + "b:\n" + value("  ");
  assert.equal(
    share(text.replace("[1", "[¦1"))?.text,
    text.replace("[1", "&l [1").replace(/\[1, 2\]\n$/, "*l\n"),
  );
});
