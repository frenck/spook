import assert from "node:assert/strict";
import test from "node:test";

import { durationPosition } from "../../../src/editor/completion/duration.ts";
import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";

function cursor(
  source: string,
  kind: DocumentKind = source.startsWith("sequence:") ? "script" : "automation",
) {
  const text = source.replace("⌖", "");
  const result = durationPosition(text, source.indexOf("⌖"), kind);
  if (!result) return;
  const { start, end, ...context } = result;
  return { ...context, replaced: text.slice(start, end) };
}

test("complete blank and partial keys in delays and both waits", () => {
  assert.deepEqual(
    cursor(
      "sequence:\r\n  - alias: 🌙\r\n    delay:\r\n      minutes: 3\r\n      se⌖c # here",
    ),
    {
      scope: "delay",
      field: "delay",
      existing: ["minutes"],
      replaced: "sec",
    },
  );
  for (const wait of ["wait_template: '{{ ready }}'", "wait_for_trigger: []"])
    assert.deepEqual(
      cursor("actions:\n  - " + wait + "\n    timeout:\n      ⌖"),
      { scope: "delay", field: "timeout", existing: [], replaced: "" },
    );
});

test("identify the actual platform and field inside control flow", () => {
  for (const [prefix, scope] of [
    ["trigger:\n  - platform: state", "trigger"],
    ["sequence:\n  - condition: state", "condition"],
    ["conditions:\n  - condition: state", "condition"],
  ])
    assert.deepEqual(
      cursor(prefix + "\n    for:\n      da⌖ys:  2\n      hours: 2"),
      {
        scope,
        owner: "state",
        field: "for",
        existing: ["hours"],
        replaced: "days:  ",
      },
    );
  assert.deepEqual(
    cursor(
      "sequence:\n  - wait_for_trigger:\n      - trigger: light.turned_on\n        options:\n          duration:\n            ⌖",
    ),
    {
      scope: "trigger",
      owner: "light.turned_on",
      field: "duration",
      existing: [],
      replaced: "",
    },
  );
  assert.deepEqual(
    cursor(
      "conditions:\n  - condition: light.is_on\n    options:\n      duration:\n        ⌖",
    ),
    {
      scope: "condition",
      owner: "light.is_on",
      field: "duration",
      existing: [],
      replaced: "",
    },
  );
});

test("literal action data keeps its schema owner, including legacy names", () => {
  for (const key of ["action", "service"])
    assert.deepEqual(
      cursor(
        "actions:\n  - repeat:\n      sequence:\n        - " +
          key +
          ": timer.start\n          data:\n            duration:\n              hours: 1\n              m⌖",
      ),
      {
        scope: "action",
        owner: "timer.start",
        field: "duration",
        existing: ["hours"],
        replaced: "m",
      },
    );
});

test("ignore values, unrelated maps, tags, ambiguous and dynamic rows", () => {
  for (const source of [
    "actions:\n  - delay:\n      ⌖# note",
    "actions:\n  - delay:\n      5⌖",
    "actions:\n  - action: timer.start\n    data:\n      duration:\n        PT1H⌖",
    "conditions:\n  - condition: state\n    variables:\n      ⌖",
    "actions:\n  - delay: {m⌖: 3}",
    "actions:\n  - event: hello\n    delay:\n      ⌖",
    "actions:\n  - delay:\n      seconds: ⌖",
    "actions:\n  - delay: |\n      ⌖",
    "actions:\n  - delay:\n      # ⌖",
    "actions:\n  - delay:\n      - ⌖",
    "actions:\n  - delay: &value\n      ⌖",
    "actions:\n  - variables:\n      delay:\n        ⌖",
    "actions:\n  - action: timer.start\n    timeout:\n      ⌖",
    "actions:\n  - action: '{{ service }}'\n    data:\n      duration:\n        ⌖",
    "actions:\n  - action: timer.start\n    service: timer.stop\n    data:\n      duration:\n        ⌖",
    "actions:\n  - action: timer.start\n    data:\n      '{{ key }}':\n        ⌖",
    "actions:\n  - action: timer.start\n    data:\n      nested:\n        delay:\n          ⌖",
    "triggers:\n  - trigger: !input name\n    for:\n      ⌖",
    "triggers:\n  - trigger: state\n    platform: state\n    for:\n      ⌖",
    "triggers:\n  - trigger: state\n    variables:\n      ⌖",
    "triggers:\n  - trigger: light.turned_on\n    target:\n      ⌖",
    "use_blueprint: {}\nactions:\n  - delay:\n      ⌖",
    "actions:\n  - delay:\n      ⌖\naction: []",
  ])
    assert.equal(cursor(source), undefined, source);
  assert.equal(cursor("actions:\n  - delay:\n      ⌖", "dashboard"), undefined);
});
