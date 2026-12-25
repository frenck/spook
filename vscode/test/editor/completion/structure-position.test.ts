import assert from "node:assert/strict";
import test from "node:test";

import { structurePosition } from "../../../src/editor/completion/structure-position.ts";
import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";

function cursor(draft: string, kind: DocumentKind = "automation") {
  const offset = draft.indexOf("⌖");
  const source = draft.replace("⌖", "");
  const result = structurePosition(source, offset, kind);
  if (!result) return;
  const { start, end, ...context } = result;
  return { ...context, token: source.slice(start, end) };
}

test("complete empty drafts and root keys without duplicating siblings", () => {
  assert.equal(cursor("⌖", "script")?.section, "root");
  assert.deepEqual(cursor("alias: 👻\r\ntri⌖ggers: []\r\nactions: []"), {
    section: "root",
    indent: 0,
    hasValue: true,
    existing: ["alias", "actions"],
    token: "triggers",
  });
  assert.equal(cursor("alias: Morning\n⌖")?.section, "root");
});

test("recognize incomplete action keys, preserving comments and existing values", () => {
  const text = "actions:\n  - ";
  assert.deepEqual(cursor(text + "⌖"), {
    section: "step",
    indent: 4,
    hasValue: false,
    existing: [],
    token: "",
  });
  assert.deepEqual(cursor(text + "ch⌖ # note"), {
    section: "step",
    indent: 4,
    hasValue: false,
    comment: true,
    existing: [],
    token: "ch",
  });
  assert.deepEqual(
    cursor(text + "action: light.turn_on\n    da⌖ta: {brightness_pct: 50}"),
    {
      section: "step",
      indent: 4,
      hasValue: true,
      existing: ["action"],
      token: "data",
    },
  );
});

test("descend through action blocks and branches in scripts and automations", () => {
  for (const [body, section] of [
    ["choose:\n      - ⌖", "branch"],
    ["choose:\n      - conditions: []\n        ⌖", "branch"],
    ["choose:\n      - sequence:\n          - ⌖", "step"],
    ["choose: []\n    default:\n      - ⌖", "step"],
    ["if: []\n    then:\n      - ⌖", "step"],
    ["if: []\n    then: []\n    else:\n      - ⌖", "step"],
    ["repeat:\n      cou⌖", "repeat"],
    ["repeat:\n      sequence:\n        - ⌖", "step"],
    ["parallel:\n      - sequence:\n          - ⌖", "step"],
    ["parallel:\n      - ⌖", "step"],
    ["wait_for_trigger:\n      - ⌖", "trigger"],
    ["repeat:\n      while:\n        - ⌖", "condition"],
    ["repeat:\n      until:\n        - ⌖", "condition"],
    ["if:\n      - ⌖", "condition"],
    ["choose:\n      - conditions:\n          - ⌖", "condition"],
    ["condition: and\n    conditions:\n      - ⌖", "condition"],
  ]) {
    assert.equal(
      cursor("sequence:\n  - " + body, "script")?.section,
      section,
      body,
    );
    assert.equal(cursor("action:\n  - " + body)?.section, section, body);
  }
});

test("recognize both forms of trigger groups and logical conditions", () => {
  for (const key of ["trigger", "triggers"])
    assert.equal(
      cursor(key + ":\n  - triggers:\n      - ⌖")?.section,
      "trigger",
    );
  for (const key of ["condition", "conditions"])
    assert.equal(
      cursor(key + ":\n  - or:\n      - not:\n          - ⌖")?.section,
      "condition",
    );
});

test("mode completion replaces only the scalar content", () => {
  for (const quote of ["", "'", '"']) {
    assert.deepEqual(
      cursor("mode: " + quote + "re⌖start" + quote + " # note"),
      {
        section: "mode",
        indent: 0,
        hasValue: true,
        existing: [],
        token: "restart",
      },
    );
  }
  assert.equal(cursor("mode:" + " ".repeat(16000) + "!⌖"), undefined);
  assert.equal(cursor("mode: ⌖", "script")?.section, "mode");
});

test("skip arbitrary mappings, values, dashboards and YAML text", () => {
  for (const source of [
    "variables:\n  actions:\n    - ⌖",
    "actions:\n  - data:\n      ⌖",
    "actions:\n  - target:\n      entity_id:\n        - ⌖",
    "actions:\n  - action: ⌖",
    "actions:\n  - action: script.run\n    data:\n      mode: ⌖",
    "alias: |\n  actions:\n    - ⌖",
    "description: >-\n  mode: re⌖",
    "alias: Morning # ⌖",
    "# ⌖",
    "mode: restart # ⌖",
    "use_blueprint:\n  path: test\n⌖",
  ])
    assert.equal(cursor(source), undefined, source);
  assert.equal(cursor("⌖", "dashboard"), undefined);
  assert.equal(
    cursor("fields:\n  example:\n    default:\n      ⌖", "script"),
    undefined,
  );
});
