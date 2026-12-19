import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { formatRange, formatYaml } from "../../../src/editor/yaml/format.ts";

function check(source: string, expected: string) {
  const result = formatYaml(source);
  assert.equal(result, expected);
  assert.deepEqual(parse(result), parse(source));
  assert.equal(formatYaml(result), result);
}

test("format nested actions without rewriting comments or quotes", () => {
  check(
    `# Night mode
alias:     "Hallway" # name
actions:
    -   action:  light.turn_on
        data:
            # template
            brightness_pct:   '{{ 100 if flag else 10 }}'
`,
    `# Night mode
alias: "Hallway" # name
actions:
  - action: light.turn_on
    data:
      # template
      brightness_pct: '{{ 100 if flag else 10 }}'
`,
  );
});

test("folded Jinja and literal markdown retain lines and relative indentation", () => {
  const yaml = `sequence:
    - action: notify.send_message
      data:
        message: >- # template
          {{ 100
             if is_state('light.room', 'on')
             else 10 }}
        title: |
          # title

            details
`;
  check(yaml, yaml.replace(/^    /gm, "  "));
});

test("custom dashboard data preserves quoted numbers, booleans and CRLF", () => {
  check(
    'views:\r\n    - cards:\r\n        - type:    custom:odd\r\n          values: [false, "001", null, 0]\r\n',
    'views:\r\n  - cards:\r\n      - type: custom:odd\r\n        values: [ false, "001", null, 0 ]\r\n',
  );
});

test("skip invalid, ambiguous and non-JSON drafts", () => {
  for (const s of [
    "",
    "a: [",
    "a: 1\na: 2",
    "a: &a 1\nb: *a",
    "a: !secret key",
    "a: .inf",
    "a: 9007199254740993",
    "a: b\n---\nc: d",
    "- a",
  ]) {
    assert.equal(formatYaml(s), undefined, s);
  }
});

test("do not normalize a decimal that loses precision when parsed", () => {
  assert.equal(
    formatYaml("value:   1.00000000000000000000000003\n"),
    undefined,
  );
});

test("explicit block indentation survives a parent changing depth", () => {
  check(
    "data:\n    body: |2- # text\n      one\n        two\n",
    "data:\n  body: |2- # text\n    one\n      two\n",
  );
});

test("selection formatting keeps adjacent YAML and partial lines untouched", () => {
  const text = "alias:    Hello\nmode:    single\nsequence:   []\n";
  const start = text.indexOf("mode");
  const end = text.indexOf("sequence");
  assert.equal(
    formatRange(text, start, end),
    text.replace("mode:    ", "mode: "),
  );
  assert.equal(formatRange(text, start + 1, end), text);
  assert.equal(formatRange(text, start, end - 4), text);
});
