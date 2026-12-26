import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument, visit } from "yaml";

import { markdownTemplates } from "../../../src/editor/dashboards/markdown-templates.ts";

function templates(text: string) {
  const doc = parseDocument(text, { logLevel: "error" });
  assert.deepEqual(doc.errors, []);
  assert.ok(isMap(doc.contents));
  const result = markdownTemplates(doc.contents);
  const original = new Set();
  visit(doc, {
    Scalar(_, node) {
      original.add(node);
    },
  });
  for (const value of result) assert.ok(original.has(value));
  return [...result].map((node) => node.value);
}

test("keep original Markdown content scalars in built-in dashboard card slots", () => {
  const text = `views:
  - header:
      card: {type: markdown, content: heading}
    cards:
      - type: vertical-stack
        cards:
          - type: horizontal-stack
            cards:
              - type: conditional
                card:
                  type: markdown
                  title: ignore
                  content: |-
                    Welcome
                    {{ user }}
          - type: entity-filter
            card: {type: markdown, content: "{{ user }}"}
  - type: sections
    sections:
      - type: grid
        cards:
          - type: grid
            cards: [{type: markdown, content: grid}]
    sidebar:
      sections:
        - cards: [{type: markdown, content: sidebar}]`;
  assert.deepEqual(templates(text), [
    "heading",
    "Welcome\n{{ user }}",
    "{{ user }}",
    "grid",
    "sidebar",
  ]);
});

test("do not descend into arbitrary payloads, entity rows, badges, custom or generated layouts", () => {
  const text = `views:
  - strategy: {}
    cards: [{type: markdown, content: generated}]
  - type: custom:view
    cards: [{type: markdown, content: custom}]
  - badges: [{type: markdown, content: badge}]
    sections:
      - type: custom:section
        cards: [{type: markdown, content: nested}]
    cards:
      - type: entities
        entities: [{type: markdown, content: row}]
      - type: picture-elements
        elements: [{type: markdown, content: element}]
      - type: custom:stack
        cards: [{type: markdown, content: stack}]
      - type: tile
        card: {type: markdown, content: payload}
        cards: [{type: markdown, content: payload}]
      - type: markdown
        content: safe
        tap_action:
          data: {type: markdown, content: payload}`;
  assert.deepEqual(templates(text), ["safe"]);
  assert.deepEqual(templates("strategy: {}\n" + text), []);
});

test("ignore aliases, anchors, tags, merges and non-string content", () => {
  assert.deepEqual(
    templates(`views:
  - cards: &cards [{type: markdown, content: shared}]
  - cards: *cards
  - cards:
      - &base {type: markdown, content: anchored}
      - *base
      - {<<: *base, type: markdown, content: merged}
      - !include {type: markdown, content: tagged}
      - {type: !secret markdown, content: opaque}
      - {type: markdown, content: !secret title}
      - {type: markdown, content: &shared secret}
      - {type: markdown, content: *shared}
      - {type: markdown, content: [text]}
      - {type: markdown, content: true}
      - {type: markdown, content: 1}
      - {type: markdown, content: null}
      - {type: markdown, content: visible}`),
    ["visible"],
  );
});
