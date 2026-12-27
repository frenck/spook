import assert from "node:assert/strict";
import test from "node:test";

import { selectionRanges } from "../../../src/editor/navigation/selection.ts";

function selections(text: string, ...words: string[]) {
  return selectionRanges(
    text,
    words.map((word) => text.indexOf(word)),
  ).map((chain) => chain.map(({ start, end }) => text.slice(start, end)));
}

test("expand a field through its whole step and branch, including attached comments", () => {
  const script = `sequence:
  - if: "{{ ready }}"
    then:
      # Kitchen
      # Evening
      - action: light.turn_on
        data:
          brightness_pct: 55 # dim
      - delay: 2
    else: []
`;
  const [values, comments] = selections(script, "55", "Kitchen");
  const step =
    "# Kitchen\n      # Evening\n      - action: light.turn_on\n        data:\n          brightness_pct: 55 # dim";
  assert.deepEqual(values.slice(0, 4), [
    "55",
    "brightness_pct: 55 # dim",
    "data:\n          brightness_pct: 55 # dim",
    step,
  ]);
  assert.equal(comments[0], step);
  assert.ok(
    values.some(
      (value) => value.startsWith("then:") && value.endsWith("delay: 2"),
    ),
  );
  assert.ok(
    values.some(
      (value) => value.startsWith("- if:") && value.endsWith("else: []"),
    ),
  );
  assert.equal(values.at(-1), script.trimEnd());
});

test("separate adjacent steps and ignore detached comments with CRLF and emoji", () => {
  const text =
    "actions:\r\n  - alias: 🌙\r\n    delay: 10\r\n  # detached\r\n\r\n  # next\r\n  - delay: 20 # wait\r\n";
  const [first, second] = selections(text, "10", "20");
  assert.equal(first[2], "- alias: 🌙\r\n    delay: 10");
  assert.equal(second[2], "# next\r\n  - delay: 20 # wait");
});

test("flow collections and aliases keep their exact source ranges", () => {
  const text = "entities: &list [light.a, *list]";
  const [entity, alias] = selections(text, "light.a", "*list");
  assert.deepEqual(entity, ["light.a", "[light.a, *list]", text]);
  assert.deepEqual(alias, ["*list", "[light.a, *list]", text]);
});

test("every chain is strictly nested even during incomplete edits", () => {
  for (const text of [
    "",
    "actions:\n  - action: [",
    "\n-\n- a\n",
    "a: {b: ",
    "sequence:\n  - delay: 1\n  - ",
  ]) {
    const offsets = Array.from({ length: text.length + 1 }, (_, i) => i);
    for (const [offset, chain] of selectionRanges(text, offsets).entries()) {
      let start = offset,
        end = offset;
      for (const span of chain) {
        assert.ok(span.start >= 0 && span.end <= text.length);
        assert.ok(span.start <= start && end <= span.end);
        assert.ok(span.start < start || end < span.end);
        ({ start, end } = span);
      }
    }
  }
});

test("a trailing step comment never takes the next step’s indentation", () => {
  for (const eol of ["\n", "\r\n"]) {
    const first = ["- alias: First", "    delay: 1", "    # wait here"].join(
      eol,
    );
    const second = "- delay: 2";
    const text = ["actions:", "  " + first, "  " + second, ""].join(eol);
    const [comment, next] = selections(text, "wait here", second);
    assert.equal(comment[0], first);
    assert.equal(next[0], second);
  }
});

test("a file that starts with a blank line does not end up in a loop", () => {
  const text = "\n# Hall\n- alias: Hall\n  actions: []\n";
  const [ranges] = selectionRanges(text, [text.indexOf("alias")]);
  assert.ok(
    ranges.some(({ start, end }) =>
      text.slice(start, end).startsWith("# Hall\n- alias"),
    ),
  );
});
