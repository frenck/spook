import assert from "node:assert/strict";
import test from "node:test";

import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";
import { inspectionIndex } from "../../../src/editor/inspection/inspection.ts";

function inspectionPath(
  text: string,
  offset: number,
  saved: string,
  kind: DocumentKind,
) {
  return inspectionIndex(
    { version: 1, getText: () => text },
    saved,
    kind,
  ).pathAt(offset);
}

function inspectionRange(
  text: string,
  path: (string | number)[],
  saved: string,
  kind: DocumentKind,
) {
  return inspectionIndex(
    { version: 1, getText: () => text },
    saved,
    kind,
  ).rangeFor(path);
}

test("paired selections share one draft read per version and respect the saved revision", () => {
  const saved =
    "views:\n  - path: home\n    cards:\n      - type: tile\n        entity: light.hall\n        name: Hall";
  let text = saved.replace("Hall", "Entry");
  let reads = 0;
  const doc = {
    version: 1,
    getText() {
      reads++;
      return text;
    },
  };
  const index = inspectionIndex(doc, saved, "dashboard");
  const path = ["views", 0, "cards", 0];
  const offset = text.indexOf("light.hall");
  assert.deepEqual(index.pathAt(offset), path);
  assert.deepEqual(index.pathAt(offset + 1), path);
  assert.ok(index.rangeFor(path));
  assert.equal(reads, 1);

  text = text.replace("light.hall", "light.deck");
  doc.version++;
  assert.equal(index.rangeFor(path), undefined);
  assert.deepEqual(index.pathAt(offset), []);
  assert.equal(reads, 2);

  const next = inspectionIndex(doc, text, "dashboard");
  assert.deepEqual(next.pathAt(offset), path);
  assert.equal(reads, 3);
});

function check(
  text: string,
  word: string,
  kind: DocumentKind,
  path: (string | number)[],
  saved = text,
) {
  const offset = text.indexOf(word);
  assert.notEqual(offset, -1);
  assert.deepEqual(inspectionPath(text, offset, saved, kind), path);
  const range = inspectionRange(text, path, saved, kind);
  assert.ok(range && range.start <= offset && offset <= range.end);
  assert.deepEqual(inspectionPath(text, range.start, saved, kind), path);
}

test("dashboard rows map to the deepest outline item and back", () => {
  const text = `views:
  - path: home
    badges: [sensor.temp]
    sections:
      - type: grid
        cards:
          - type: vertical-stack
            cards:
              - type: entities
                entities:
                  - light.hall
                  - entity: light.garden
                    name: Garden
          - type: custom:foo
            options: {cards: [{type: lookalike}]}`.replaceAll("\n", "\r\n");
  const section = ["views", 0, "sections", 0];
  const nested = [...section, "cards", 0, "cards", 0];
  check(text, "sensor.temp", "dashboard", ["views", 0, "badges", 0]);
  check(text, "grid", "dashboard", section);
  check(text, "- type: entities", "dashboard", nested);
  check(text, "light.hall", "dashboard", [...nested, "entities", 0]);
  check(text, "Garden", "dashboard", [...nested, "entities", 1]);
  check(text, "lookalike", "dashboard", [...section, "cards", 1]);
  assert.equal(
    inspectionRange(text, ["views", 0, "path"], text, "dashboard"),
    undefined,
  );
});

test("automation indexes include skipped items and nested branches", () => {
  const text = `triggers:
  - trigger: state
    entity_id: light.porch
conditions:
  - or:
      - "{{ ready }}"
actions:
  - unknown: true
  - choose:
      - conditions: [{condition: time}]
        sequence:
          - repeat:
              count: 3
              sequence:
                - action: light.turn_off
                  data: {actions: [{delay: 30}]}`;
  check(text, "light.porch", "automation", ["triggers", 0]);
  check(text, "ready", "automation", ["conditions", 0, "or", 0]);
  check(text, "time", "automation", [
    "actions",
    1,
    "choose",
    0,
    "conditions",
    0,
  ]);
  check(text, "delay", "automation", [
    "actions",
    1,
    "choose",
    0,
    "sequence",
    0,
    "repeat",
    "sequence",
    0,
  ]);
  assert.deepEqual(
    inspectionPath(text, text.indexOf("  - trigger"), text, "automation"),
    ["triggers", 0],
  );
  assert.deepEqual(
    inspectionPath(text, text.indexOf("unknown"), text, "automation"),
    [],
  );
});

test("legacy singular rows keep their actual path", () => {
  const text = `trigger: {platform: event}
action:
  - if: "{{ quiet }}"
    then: {service: light.turn_on}`;
  check(text, "event", "automation", ["trigger"]);
  check(text, "quiet", "automation", ["action", 0, "if"]);
  check(text, "turn_on", "automation", ["action", 0, "then"]);
});

test("changed values with stable identity match, inserted and reordered steps clear", () => {
  const saved = `actions:
  - action: light.turn_on
    data: {brightness: 100}
  - action: light.turn_off`;
  check(saved.replace("100", "80"), "80", "automation", ["actions", 0], saved);
  for (const text of [
    saved.replace("100", "80").replace("turn_off", "turn_on"),
    saved.replace("turn_off", "turn_on").replace("turn_on", "turn_off"),
    saved.replace("actions:", "actions:\n  - delay: 1"),
    saved + "\nactions: []",
    saved + "\nx: [",
    saved + "\nx: &x 1\ny: *x",
  ]) {
    assert.deepEqual(
      inspectionPath(text, text.indexOf("brightness"), saved, "automation"),
      [],
    );
    assert.equal(
      inspectionRange(text, ["actions", 0], saved, "automation"),
      undefined,
    );
  }
});

test("dashboard edits with a stable saved path keep focus, moved views do not", () => {
  const saved = `views:
  - path: home
    cards:
      - type: button
        entity: light.hall
        show_name: true
  - path: kitchen`;
  const text = saved.replace("true", "false");
  check(text, "false", "dashboard", ["views", 0, "cards", 0], saved);
  assert.deepEqual(
    inspectionPath(
      text,
      text.indexOf("false"),
      saved.replace("home", "other"),
      "dashboard",
    ),
    [],
  );
  assert.deepEqual(
    inspectionPath(
      text,
      text.indexOf("false"),
      saved.replace("light.hall", "light.entry"),
      "dashboard",
    ),
    [],
  );
});

test("script inspection follows shorthand conditions and nested sequence steps", () => {
  const text = `fields:
  room: {description: Where to turn on lights}
sequence:
  - if: "{{ ready }}"
    then:
      - parallel:
          - sequence:
              - action: light.turn_on
                target: {entity_id: light.hall}
          - delay: 5
    else: {stop: Skipped}`;
  check(text, "ready", "script", ["sequence", 0, "if"]);
  const branch = ["sequence", 0, "then", 0, "parallel"];
  check(text, "light.hall", "script", [...branch, 0, "sequence", 0]);
  check(text, "delay", "script", [...branch, 1]);
  check(text, "Skipped", "script", ["sequence", 0, "else"]);
  assert.deepEqual(
    inspectionPath(text, text.indexOf("room"), text, "script"),
    [],
  );
  assert.equal(
    inspectionRange(text, ["actions", 0], text, "script"),
    undefined,
  );
});

test("script steps keep focus across value edits but not moved or replaced steps", () => {
  const saved = `sequence:
  - alias: Hallway
    if: "{{ ready }}"
    then:
      - action: light.turn_on
        data: {brightness: 70}
      - action: light.turn_off`;
  const path = ["sequence", 0, "then", 0];
  check(saved.replace("70", "42"), "42", "script", path, saved);
  for (const draft of [
    saved.replace("Hallway", "Bedroom"),
    saved.replace("then:", "then:\n      - delay: 1"),
    saved.replace("turn_off", "turn_on").replace("turn_on", "turn_off"),
  ]) {
    assert.deepEqual(
      inspectionPath(draft, draft.indexOf("brightness"), saved, "script"),
      [],
    );
    assert.equal(inspectionRange(draft, path, saved, "script"), undefined);
  }
});

test("match an unlabelled branch only while its predicate stays unique", () => {
  const branch = `  - if: [{condition: state, entity_id: light.hall, state: "on"}]
    then:
      - action: light.turn_on
        data: {brightness: 70}`;
  const saved = "sequence:\n" + branch;
  const draft = saved.replace("70", "42");
  check(draft, "42", "script", ["sequence", 0, "then", 0], saved);
  for (const [text, base] of [
    [draft.replace("hall", "kitchen"), saved],
    [draft + "\n" + branch, saved + "\n" + branch],
  ])
    assert.deepEqual(
      inspectionPath(text, text.indexOf("42"), base, "script"),
      [],
    );
});
