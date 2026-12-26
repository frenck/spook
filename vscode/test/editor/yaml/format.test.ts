import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  formatConfiguration,
  formatConfigurationRange,
  formatRange,
  formatYaml,
} from "../../../src/editor/yaml/format.ts";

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
  check(yaml, yaml.replace(/^ {4}/gm, "  "));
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

test("workspace roots retain all Home Assistant references without resolving them", () => {
  const text = `default_config:
homeassistant:
    packages:   !include_dir_named "my packages"
automation:   !include automations.yaml
group:    !include_dir_merge_named groups
sensor:   !include_dir_list sensors
scene:  !include_dir_merge_list scenes
http:
    password:   !secret 'front door' # private
    host:    !env_var HOST 127.0.0.1
`;
  const formatted = formatConfiguration(text);
  assert.equal(
    formatted,
    `default_config:
homeassistant:
  packages: !include_dir_named "my packages"
automation: !include automations.yaml
group: !include_dir_merge_named groups
sensor: !include_dir_list sensors
scene: !include_dir_merge_list scenes
http:
  password: !secret 'front door' # private
  host: !env_var HOST 127.0.0.1
`,
  );
  assert.equal(formatConfiguration(formatted), formatted);
  assert.equal(formatYaml(text), undefined);
});

test("workspace lists retain scalar types and spellings across YAML schemas", () => {
  const source = `-   alias:    "On"
    id:    000123
    variables:
        when:    12:00:00
        decimal:   1.234567890123456789
        token:   !secret 001
        option:   !input false
        flags:   [true, off, 'off', null, ~]
`;
  assert.equal(
    formatConfiguration(source),
    `- alias: "On"
  id: 000123
  variables:
    when: 12:00:00
    decimal: 1.234567890123456789
    token: !secret 001
    option: !input false
    flags: [ true, off, 'off', null, ~ ]
`,
  );
});

test("workspace formatting keeps template lines, comments and CRLF", () => {
  const source =
    "variables:\r\n    target:   !input target\r\n    value: >- # template\r\n      {{ x\r\n        + y }}\r\n";
  assert.equal(
    formatConfiguration(source),
    source.replace(/^ {4}/gm, "  ").replace("target:   ", "target: "),
  );
});

test("workspace formatting skips ambiguous tags and unsafe syntax", () => {
  for (const source of [
    "key: !custom abc",
    "key: !include [one, two]",
    "key: !secret",
    "key: !input |\n  name",
    "key: !!str 123",
    "key: &x 1\ncopy: *missing",
    "<<: {mode: single}",
    "key: !secret a\nkey: !secret b",
    "key: !input first\n---\nkey: !input second",
    'key: !secret "p\\u0061th"',
    "broken: [",
  ])
    assert.equal(formatConfiguration(source), undefined, source);
});

test("workspace selections recheck the complete document before changing indentation", () => {
  const text = "alias:   Hello\npassword:    !secret key # keep\nother:    x\n";
  const start = text.indexOf("password");
  const end = text.indexOf("other");
  assert.equal(
    formatConfigurationRange(text, start, end),
    text.replace("password:    ", "password: "),
  );
  assert.equal(formatConfigurationRange(text, start + 1, end), text);
  const nested = "parent:\n    first:  a\n    second: b\n";
  assert.equal(
    formatConfigurationRange(
      nested,
      nested.indexOf("    "),
      nested.indexOf("    second"),
    ),
    undefined,
  );
});

test("configuration keeps anchors, alias targets, order, comments and significant quoting", () => {
  const source = `# Shared values
values:   &options
    first:   &flag 'off' # flag
    other:   &other "001"
    flags:   [*flag,*other,*flag]
    nested:  &list [on,0001]
copy:   *options # same mapping
list:   *list
`;
  const result = formatConfiguration(source);
  assert.equal(
    result,
    `# Shared values
values: &options
  first: &flag 'off' # flag
  other: &other "001"
  flags: [ *flag, *other, *flag ]
  nested: &list [ on, 0001 ]
copy: *options # same mapping
list: *list
`,
  );
  assert.equal(formatConfiguration(result), result);
  assert.equal(formatYaml(source), undefined);
});

test("configuration retains ordered mapping merges without materializing fields", () => {
  const source = `base: &base
    mode:    single
fallback: &other {mode: parallel}
one:
    <<:    *base
    mode:  queued
two:
    <<:   [*base,*other] # first wins
`;
  const result = formatConfiguration(source);
  assert.equal(
    result,
    `base: &base
  mode: single
fallback: &other { mode: parallel }
one:
  <<: *base
  mode: queued
two:
  <<: [ *base, *other ] # first wins
`,
  );
  assert.equal(formatConfiguration(result), result);
  assert.equal(formatYaml(source), undefined);
});

test("preserve anchored block scalars, local tags and references across selections", () => {
  const source = `values:
    title:   &title >- # template
      {{ value
         + 1 }}
    secret:    &secret !secret 'code'
copy:    *title
password:   *secret # leave
`.replaceAll("\n", "\r\n");
  const result = formatConfiguration(source);
  assert.equal(result, source.replace(/^ {4}/gm, "  ").replace(/: +/g, ": "));
  assert.equal(formatConfiguration(result), result);
  assert.equal(
    formatConfigurationRange(
      source,
      source.indexOf("copy:"),
      source.indexOf("password:"),
    ),
    source.replace("copy:    ", "copy: "),
  );
});

test("decline ambiguous, missing, forward, recursive or invalid merge references", () => {
  for (const source of [
    "a: &x 1\nb: &x 2\nc: *x",
    "a: *x\nb: &x 1",
    "a: &x [*x]",
    "a: &x\n  b: &y\n    c: *x",
    "a: &x {<<: *x}",
    "a: &x 1\nb: {<<: *x}",
    "a: &x {}\nb: {<<: [*x, 1]}",
    "a: &x {}\nb: {<<: []}",
    "a: &x {}\n*x : b",
    "a: &x.y value\nb: *x.y",
    'a: &x "p\\u0061th"\nb: *x',
  ])
    assert.equal(formatConfiguration(source), undefined, source);
});

test("compare a compact alias graph without expanding it", () => {
  const rows = ["first: &n0 [1]"];
  for (let i = 1; i <= 16; i++)
    rows.push(`row${i}:   &n${i} [*n${i - 1}, *n${i - 1}, *n${i - 1}]`);
  const result = formatConfiguration(rows.join("\n"));
  assert.ok(result);
  assert.match(result, /row16: &n16 \[ \*n15, \*n15, \*n15 \]/);
  assert.equal(formatConfiguration(result), result);
});

test("included fragments retain exact tags and scalar spelling without accepting unknown syntax", () => {
  for (const reference of [
    "!secret   'front door'",
    "!include_dir_named   scripts",
    "!input   room",
    "!env_var   HOST 127.0.0.1",
  ]) {
    const text = reference + " # keep\n";
    const expected = text.replace("   ", " ");
    assert.equal(formatConfiguration(text, true), expected);
    assert.equal(formatConfiguration(expected, true), expected);
    assert.equal(formatConfiguration(text), undefined);
    assert.equal(formatYaml(text), undefined);
  }
  for (const rejected of [
    "!include",
    "!custom   abc",
    "!secret   [key]",
    "!input   |\n  key",
    "plain text",
    '!include "p\\u0061th"',
  ])
    assert.equal(formatConfiguration(rejected, true), undefined);
});

test("package, scene, blueprint and action fragments keep their independent file roots", () => {
  for (const [text, expected] of [
    [
      "input_boolean:\n    guest:\n        name:   'On' # keep\n",
      "input_boolean:\n  guest:\n    name: 'On' # keep\n",
    ],
    [
      '-   name:   Movie\n    entities:\n        light.hall:   "off"\n',
      '- name: Movie\n  entities:\n    light.hall: "off"\n',
    ],
    [
      "blueprint:\n    domain:   automation\n    name:   Porch\nactions:   !input steps\n",
      "blueprint:\n  domain: automation\n  name: Porch\nactions: !input steps\n",
    ],
    [
      "-   action:   light.turn_on\n    target:   !include lamp.yaml\n",
      "- action: light.turn_on\n  target: !include lamp.yaml\n",
    ],
  ]) {
    assert.equal(formatConfiguration(text, true), expected);
    assert.equal(formatConfiguration(expected, true), expected);
  }
});

test("a range beside a folded block preserves CRLF and unselected spacing", () => {
  const text =
    "- alias:    Hello\r\n  description: >-\r\n    {{ name }}\r\n  actions:    []\r\n";
  const end = text.indexOf("  description");
  const expected = text.replace("alias:    ", "alias: ");
  assert.equal(formatConfigurationRange(text, 0, end), expected);
  assert.equal(formatConfigurationRange(expected, 0, end), expected);
});
