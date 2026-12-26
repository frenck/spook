import assert from "node:assert/strict";
import test from "node:test";

import { templateTokens } from "../../../../src/editor/configuration/highlighting/tokens.ts";
import { fakeDocument } from "../../../document.ts";
import { settings } from "../../../settings.ts";

function tokens(text: string, domain?: string) {
  return templateTokens(fakeDocument(text), domain).map(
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

test("dashboard Markdown uses the actual card slot and stops before adjacent YAML", () => {
  assert.deepEqual(
    tokens(
      `views:
  - cards:
      - type: vertical-stack
        cards:
          - type: markdown
            content: |-
              ## Hallway lighting
              👻 **Motion** and *light* [Help](/help) \`code\`
              \`\`\`yaml
              ## still code
      - type: entities
        content: "**not a Markdown card**"
        entities:
          - type: markdown
            content: "**not a card slot**"
      - type: markdown
        content: !secret ignored`.replaceAll("\n", "\r\n"),
    ),
    [
      ["## Hallway lighting", "spookHeading"],
      ["**Motion**", "spookBold"],
      ["*light*", "spookItalic"],
      ["[Help](/help)", "spookLink"],
      ["`code`", "spookCode"],
      ["```yaml", "spookCode"],
      ["## still code", "spookCode"],
    ],
  );
});

test("Markdown leaves Jinja tokens intact without overlapping or crossing lines", () => {
  const text = `views:
  - cards:
      - content: >-
          # {{ room }} lights
          {{ "**value**" }} **more**
        type: markdown`;
  let end = 0;
  for (const token of templateTokens(fakeDocument(text))) {
    assert.ok(token.start >= end);
    end = token.start + token.length;
    assert.doesNotMatch(text.slice(token.start, end), /[\r\n]/);
  }
  assert.deepEqual(
    tokens(text).filter(([part]) => part.trim()),
    [
      ["# ", "spookHeading"],
      ["{{", "operator"],
      ["room", "variable"],
      ["}}", "operator"],
      [" lights", "spookHeading"],
      ["{{", "operator"],
      ['"**value**"', "string"],
      ["}}", "operator"],
      ["**more**", "spookBold"],
    ],
  );
});

test("blueprint descriptions include sections and inputs, excluding defaults and ordinary descriptions", () => {
  assert.deepEqual(
    tokens(`blueprint:
  domain: automation
  description: "**Setup**"
  input:
    room:
      description: Choose the _room_
      input:
        light:
          description: '[Light](/help)'
          default: "**leave alone**"
description: "**ordinary YAML**"`),
    [
      ["**Setup**", "spookBold"],
      ["_room_", "spookItalic"],
      ["[Light](/help)", "spookLink"],
    ],
  );
});

test("every embedded Markdown style has a theme scope and is enabled by default", async () => {
  const { default: manifest } = await import("../../../../package.json", {
    with: { type: "json" },
  });
  const { markdownTypes } =
    await import("../../../../src/editor/configuration/highlighting/markdown.ts");
  const { semanticTokenTypes, semanticTokenScopes } = manifest.contributes;
  assert.equal(settings["spook.templates.semanticHighlighting"]?.default, true);
  for (const name of markdownTypes) {
    assert.ok(semanticTokenTypes.some(({ id }) => id === name));
    assert.ok(
      semanticTokenScopes.some(({ scopes }) =>
        scopes[name]?.some((scope) => scope.endsWith(".markdown")),
      ),
    );
  }
});

test("script descriptions and field help use Markdown without changing ordinary YAML", () => {
  const script = `description: "**Hello**"
fields:
  room:
    description: Choose the *room*
    example: "**plain**"
sequence:
  - variables:
      description: "**plain**"`;
  const expected = [
    ["**Hello**", "spookBold"],
    ["*room*", "spookItalic"],
  ];
  assert.deepEqual(tokens(script), expected);
  assert.deepEqual(
    tokens("evening:\n" + script.replace(/^/gm, "  "), "script"),
    expected,
  );
  assert.deepEqual(
    tokens("script lights:\n  evening:\n" + script.replace(/^/gm, "    ")),
    expected,
  );
  assert.deepEqual(tokens(script, "sensor"), []);
  assert.deepEqual(tokens('description: "**plain**"\nactions: []'), []);
});

test("persistent notification bodies highlight Markdown and Jinja in nested actions", () => {
  assert.deepEqual(
    tokens(`automation:
  - actions:
      - choose:
          - conditions: []
            sequence:
              - action: persistent_notification.create
                data:
                  message: |
                    # Alert
                    **Motion** in {{ room }}
                  title: "**plain**"
      - service: notify.persistent_notification
        data_template:
          message: "[Open](/lovelace)"
      - action: notify.mobile_app
        data:
          message: "**plain**"
      - variables:
          nested:
            action: persistent_notification.create
            data:
              message: "**plain**"
      - action: persistent_notification.create
        data:
          message: !secret "**plain**"`),
    [
      ["# Alert", "spookHeading"],
      ["**Motion**", "spookBold"],
      ["{{", "operator"],
      ["room", "variable"],
      ["}}", "operator"],
      ["[Open](/lovelace)", "spookLink"],
    ],
  );
});

test("to-do actions highlight item descriptions but leave summaries alone", () => {
  assert.deepEqual(
    tokens(
      `- actions:
    - action: todo.add_item
      data:
        item: "**plain**"
        description: "**Shopping**"
    - action: todo.update_item
      data:
        description: "[List](/list)"
    - action: calendar.create_event
      data:
        description: "**plain**"`,
      "automation",
    ),
    [
      ["**Shopping**", "spookBold"],
      ["[List](/list)", "spookLink"],
    ],
  );
});
