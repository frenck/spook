import assert from "node:assert/strict";
import test from "node:test";

import { durationStart } from "../../../src/editor/completion/duration-start.ts";
import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";

function cursor(
  source: string,
  kind: DocumentKind = source.startsWith("sequence:") ? "script" : "automation",
) {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  const result = durationStart(text, offset, kind);
  if (!result) return;
  const { start, end, indent, units } = result;
  assert.ok(start <= offset && offset <= end);
  assert.equal(text[start - 1], ":");
  assert.deepEqual(units, [
    "days",
    "hours",
    "minutes",
    "seconds",
    "milliseconds",
  ]);
  return { indent, replaced: text.slice(start, end) };
}

test("replace only whitespace after the colon and align units beneath the key", () => {
  assert.deepEqual(cursor("actions:\n  - delay:⌖"), {
    indent: "      ",
    replaced: "",
  });
  assert.deepEqual(
    cursor("sequence:\r\n  - alias: 🌙\r\n    delay:  ⌖  \r\n  - delay: 3"),
    { indent: "      ", replaced: "    " },
  );
  assert.deepEqual(
    cursor("actions:\n  - repeat:\n      sequence:\n        - delay: ⌖"),
    { indent: "            ", replaced: " " },
  );
  for (const wait of ["wait_template: '{{ done }}'", "wait_for_trigger: []"]) {
    assert.deepEqual(
      cursor(
        "actions:\n  - " +
          wait +
          "\n    timeout: ⌖\n    continue_on_timeout: false",
      ),
      { indent: "      ", replaced: " " },
    );
  }
});

test("offer units only on supported classic for fields", () => {
  for (const owner of [
    "triggers:\n  - trigger: state",
    "trigger:\n  - platform: numeric_state",
    "triggers:\n  - trigger: template",
    "conditions:\n  - condition: state",
    "sequence:\n  - condition: state",
  ])
    assert.deepEqual(cursor(owner + "\n    for:⌖ "), {
      indent: "      ",
      replaced: " ",
    });
});

test("skip comments, populated values, flow layouts and unrelated fields", () => {
  for (const text of [
    "actions:\n  - delay⌖:",
    "actions:\n  - delay: ⌖# keep",
    "actions:\n  - delay: ⌖3",
    "actions:\n  - delay: ⌖\n      minutes: 3",
    "actions:\n  - delay: ⌖\n        # keep\n        3",
    "actions:\n  - delay: ⌖\n      - 2",
    "actions:\n  - delay: ⌖\n        seconds: 3",
    "actions:\n  - delay: ⌖\n      {}",
    "actions: [{delay: ⌖}]",
    "actions:\n  - timeout: ⌖",
    "actions:\n  - action: timer.start\n    data:\n      delay: ⌖",
    "actions:\n  - variables:\n      delay: ⌖",
    "actions:\n  - delay: ⌖\n    event: hi",
    "conditions:\n  - condition: numeric_state\n    for: ⌖",
    "triggers:\n  - trigger: event\n    for: ⌖",
    "alias: |\n  delay: ⌖",
    "use_blueprint: {}\nactions:\n  - delay: ⌖",
  ])
    assert.equal(cursor(text), undefined, text);
  assert.equal(cursor("actions:\n  - delay: ⌖", "dashboard"), undefined);
});
