import assert from "node:assert/strict";
import test from "node:test";
import { templateTokens } from "../../../../src/editor/configuration/highlighting/tokens.ts";

function tokens(text: string) {
  return templateTokens({ version: 1, getText: () => text }).map(
    ({ start, length, type }) => [text.slice(start, start + length), type],
  );
}

test("Jinja tokens retain YAML escapes and UTF-16 offsets", () => {
  assert.deepEqual(
    tokens(String.raw`a: '👻 {{ states(''sensor.room'') | int(0) }}'
b: "{{ \"}}\" }}"`),
    [
      ["{{", "operator"],
      ["states", "function"],
      ["''sensor.room''", "string"],
      ["|", "operator"],
      ["int", "function"],
      ["0", "number"],
      ["}}", "operator"],
      ["{{", "operator"],
      [String.raw`\"}}\"`, "string"],
      ["}}", "operator"],
    ],
  );
});

test("folded Jinja and comments produce single-line tokens", () => {
  assert.deepEqual(
    tokens(
      "a: >- # {{ ignored }}\r\n  {%- if\r\n  trigger and false -%}\r\n  {# {{\r\n  }} #}",
    ),
    [
      ["{%-", "operator"],
      ["if", "keyword"],
      ["trigger", "variable"],
      ["and", "operator"],
      ["false", "enumMember"],
      ["-", "operator"],
      ["%}", "operator"],
      ["{# {{", "comment"],
      ["  }} #}", "comment"],
    ],
  );
});

test("unfinished expressions stay inside one scalar and skip non-template contexts", () => {
  assert.deepEqual(
    tokens(`a: |
  {{ incomplete(
"{{ key }}": "plain" # {{ comment }}
workflow: "\${{ github.ref }}"
password: !secret "{{ name }}"
other: "{{ ok }}"`),
    [
      ["{{", "operator"],
      ["incomplete", "function"],
      ["{{", "operator"],
      ["ok", "variable"],
      ["}}", "operator"],
    ],
  );
});
