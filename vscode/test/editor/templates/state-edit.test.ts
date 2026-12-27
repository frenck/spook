import assert from "node:assert/strict";
import test from "node:test";

import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";
import { validatedStateEdit } from "../../../src/editor/templates/state-edit.ts";

function finding(text: string) {
  const start = text.indexOf("On");
  return {
    start,
    end: start + 2,
    stateFix: { entity: "light.hall", state: "On", suggestion: "on" },
  };
}
function script(expression: string) {
  return `sequence:\n  - wait_template: "{{ ${expression} }}"\n`;
}
function check(text: string, kind: DocumentKind = "script") {
  const { start, end } = finding(text);
  assert.deepEqual(
    validatedStateEdit(text, kind, finding(text)),
    { start, end, text: "on" },
    text,
  );
}

test("edit the exact literal in a direct state test or comparison", () => {
  for (const expression of [
    "is_state('light.hall', 'On')",
    "is_state('light.hall', ['off', 'On'])",
    "states('light.hall') == 'On'",
    "states('light.hall') != 'On' and enabled",
    "states('light.hall') not in ['off', 'On']",
  ])
    check(script(expression));
  check(
    `actions:
  - wait_template: >-
      🎃 {% if states('light.hall')
      == 'On' %}yes{% endif %}
`.replaceAll("\n", "\r\n"),
    "automation",
  );
  check(`sequence:
  - wait_template: '{{ is_state(''light.hall'', ''On'') }}'
`);
  check(String.raw`sequence:
  - wait_template: "{{ states(\"light.hall\") == \"On\" }}"
`);
});

test("reject dynamic IDs, transformed states, ambiguous expressions and shadowing", () => {
  for (const expression of [
    "is_state('light.other', 'On')",
    "is_state(lamp, 'On')",
    "is_state('light.hall', 'On' ~ suffix)",
    "is_state('light.hall', ['On', mode])",
    "is_state('light.hall', ['On', 'on'])",
    "obj.is_state('light.hall','On')",
    "state_attr('light.hall', 'On')",
    "states('light.hall') | lower == 'On'",
    "states('light.hall') == 'On' | upper",
    "states('light.hall') in ['On'] | list",
    "prefix ~ states('light.hall') == 'On'",
    "states('light.hall') == 'On' + suffix",
    "states('light.hall') == prefix ~ 'On'",
    "is_state('light.hall','On'",
    "states('light.hall') == 'On' == other",
  ]) {
    const text = script(expression);
    assert.equal(
      validatedStateEdit(text, "script", finding(text)),
      undefined,
      text,
    );
  }
  const text = script("is_state('light.hall', 'On')");
  for (const source of [
    "fields:\n  is_state: {}\n" + text,
    text.replace("{{", "{% set is_state = other %}{{"),
    text.replace("{{", "{% raw %}{{").replace("}}", "}}{% endraw %}"),
    text.replace("{{", "{# {{").replace("}}", "}} #}"),
    text.replace("wait_template", "alias"),
    text.replace("wait_template: ", "wait_template: &shared "),
    text + "bad: [",
    text.replace("sequence", "unrelated"),
  ])
    assert.equal(
      validatedStateEdit(source, "script", finding(source)),
      undefined,
      source,
    );
});

test("require exact offsets and safe suggestion text", () => {
  const text = script("is_state('light.hall', 'On')");
  const issue = finding(text);
  for (const suggestion of [
    "",
    " ",
    "On",
    "on'",
    "on\n",
    "on\\x",
    "{{ value }}",
    "on: x",
  ]) {
    assert.equal(
      validatedStateEdit(text, "script", {
        ...issue,
        stateFix: { ...issue.stateFix, suggestion },
      }),
      undefined,
    );
  }
  assert.equal(
    validatedStateEdit(text, "script", { ...issue, start: issue.start - 1 }),
    undefined,
  );
  assert.equal(
    validatedStateEdit(text, "script", {
      ...issue,
      stateFix: { ...issue.stateFix, state: "O" },
      end: issue.end - 1,
    }),
    undefined,
  );
  assert.equal(
    validatedStateEdit(text, "script", {
      ...issue,
      stateFix: { ...issue.stateFix, suggestion: "Mode_2 - Warm" },
    })?.text,
    "Mode_2 - Warm",
  );
});

test("dashboard state corrections are confined to built-in Markdown cards", () => {
  const text = `views:
  - cards:
      - type: markdown
        content: "{{ states('light.hall') == 'On' }}"
`;
  check(text, "dashboard");
  const custom = text.replace("markdown", "custom:markdown");
  assert.equal(
    validatedStateEdit(custom, "dashboard", finding(custom)),
    undefined,
  );
});
