import assert from "node:assert/strict";
import test from "node:test";

import { parse, parseDocument } from "yaml";

import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";
import {
  keepAsNotes,
  noteOffers,
} from "../../../src/editor/roundtrip/notes.ts";
import { applyEdits } from "../../../src/editor/yaml/spans.ts";

function kept(text: string, kind: DocumentKind = "automation") {
  return applyEdits(text, keepAsNotes(text, noteOffers(text, kind)));
}

const step = (comment: string) =>
  `alias: Hall\nactions:\n  ${comment.split("\n").join("\n  ")}\n  - action: light.turn_on\n    target:\n      entity_id: light.hall\n`;

// Remarks for people, and YAML that somebody switched off. The first may move,
// the second never may: a step in a note looks saved and does nothing.
const sentences = [
  "# Turn on the light",
  "#Turn on the light",
  "# Hallway",
  "# note: ask Anna",
  "# TODO: dim it",
  "# todo: dim",
  "# Anna: dim the lights before ten",
  "# the lamp: only when it is dark",
  "# idea: dim it at night",
  "# was 50",
  "# 50% is bright enough",
  "# See https://example.com/lamps: the second one",
  "# - Anna wants this off after ten",
  "# Uses {{ states('light.hall') }} to find out",
  "# Doe het licht aan, maar niet als de kinderen slapen",
  "# let op: alleen als er iemand thuis is",
  "# Opmerking: Anna vraagt hierom",
  "# Schaltet das Licht nur ein, wenn es dunkel ist",
  "# Achtung: nicht ändern",
  "# hinweis: Anna",
  "# Allume la lumière : seulement le soir",
  "# à faire : baisser la lumière",
  "# Enciende la luz, pero no de día",
  "# ojo: solo de noche",
  "# Accende la luce solo di sera",
  "# Só de noite, para não acordar ninguém",
  "# 夜だけ点灯する",
  "# 注意：不要改动",
  "# ---- Morning ----",
  "# Anna's idea, not mine",
  "# First this\n# and then that",
];

const switchedOff = [
  "# - action: light.turn_off",
  "#- action: light.turn_off",
  "# action: light.turn_off",
  "# entity_id: light.hall",
  "# light.hall",
  "# light.hall, light.kitchen",
  "# - light.hall",
  "# - hall",
  "# brightness: 50",
  "# transition: 2",
  "# rgb_color: [255, 0, 0]",
  "# data:",
  "# target:",
  '# to: "on"',
  '# "on": something in the hall',
  "# message: Somebody is at the door",
  "# for: 5 minutes at least",
  "# enabled: false",
  "# - delay: 5",
  "# - wait_template: \"{{ is_state('light.hall', 'on') }}\"",
  "# {{ states('light.hall') }}",
  "# {% if is_state('light.hall', 'on') %}",
  "# is_state('light.hall', 'on') and",
  "# value > 50 }}",
  "# {entity_id: light.hall}",
  "# [light.hall]",
  "# !include hall.yaml",
  "# <<: *defaults",
  "# *defaults",
  "# true",
  "# mijn_lamp: aan in de avond",
  "# 50",
  "# ------",
  "#",
  "# - action: light.turn_off\n#   target:\n#     entity_id: light.hall",
  "# Before, this was:\n# - action: light.turn_off",
  "# yamllint disable-line",
  "#region Lights",
  "# yaml-language-server: $schema=x",
];

for (const comment of sentences)
  test(`a sentence can become a note: ${JSON.stringify(comment)}`, () => {
    const text = step(comment);
    const [offer, ...rest] = noteOffers(text, "automation");
    assert.ok(offer);
    assert.equal(rest.length, 0);

    const note = comment
      .split("\n")
      .map((line) => line.replace(/^# ?/, ""))
      .join("\n");
    const { actions } = parse(kept(text));
    assert.equal(actions[0].note, note);
  });

for (const comment of switchedOff)
  test(`switched-off YAML is left alone: ${JSON.stringify(comment)}`, () => {
    assert.deepEqual(noteOffers(step(comment), "automation"), []);
  });

// Took minutes once, on a line people draw between two parts of their YAML.
test("a long divider is read at once", () => {
  const started = performance.now();
  noteOffers(step("# " + "_".repeat(200) + " Morning"), "automation");
  noteOffers(step("# " + "_".repeat(200) + "!"), "automation");
  noteOffers(step("# " + "a.".repeat(200) + "!"), "automation");
  assert.ok(performance.now() - started < 1000);
});

test("the note goes behind what the step is", () => {
  assert.equal(
    kept(step("# Turn on the light")),
    "alias: Hall\nactions:\n  - action: light.turn_on\n    note: Turn on the light\n    target:\n      entity_id: light.hall\n",
  );
  assert.equal(
    kept(
      "actions:\n  # One of these\n  - alias: Pick\n    choose:\n      # At night\n      - conditions: []\n        sequence: []\n",
    ),
    "actions:\n  - alias: Pick\n    note: One of these\n    choose:\n      - note: At night\n        conditions: []\n        sequence: []\n",
  );
  // A long step says why at the top, not below everything it holds.
  assert.equal(
    kept(
      "actions:\n  # Only at night\n  - if:\n      - condition: sun\n    then: []\n",
    ),
    "actions:\n  - note: Only at night\n    if:\n      - condition: sun\n    then: []\n",
  );
});

test("several lines become one note in a block", () => {
  assert.equal(
    kept(step("# First this\n#\n#   - and that\n# Last")),
    "alias: Hall\nactions:\n  - action: light.turn_on\n    note: |-\n      First this\n\n        - and that\n      Last\n    target:\n      entity_id: light.hall\n",
  );
});

test("text that YAML reads as something else is quoted", () => {
  for (const comment of [
    "# yes, it is: really # so",
    '# - Anna\'s "idea"',
    "# 'quoted' and more",
    "# {{ a template }} in the middle, no: at the start",
    "# > bigger",
    "# @home only",
    "# 12:30 o'clock",
    "# Trailing colon:",
    "# back\\slash \\n and tab\there",
  ]) {
    const text = step(comment);
    if (!noteOffers(text, "automation").length) continue;
    const result = kept(text);
    for (const version of ["1.1", "1.2"] as const)
      assert.equal(
        parse(result, { version }).actions[0].note,
        comment.slice(2),
        result,
      );
  }
  assert.match(kept(step("# note: ask Anna")), /note: "note: ask Anna"/);
});

test("a note that is there gets a line, and keeps its own", () => {
  const with_ = (note: string) =>
    `actions:\n  # New\n  - action: light.turn_on\n    data: {}\n    note: ${note}\n    enabled: true\n`;
  const block = with_("|-\n      Old\n      New");
  assert.equal(kept(with_("Old")), block.replace("  # New\n", ""));
  for (const [old, note] of [
    ["|\n      One\n      Two", "One\nTwo\nNew"],
    [">-\n      One\n      Two", "One Two\nNew"],
    ['"a: b"', "a: b\nNew"],
    ["", "New"],
    ["~", "New"],
    ["''", "New"],
  ]) {
    const { actions } = parse(kept(with_(old)));
    assert.deepEqual(actions, [
      { action: "light.turn_on", data: {}, note, enabled: true },
    ]);
  }
  // No text to add a line to.
  for (const note of ["&here Old", "[Old]", "5", "!input old"])
    assert.deepEqual(noteOffers(with_(note), "automation"), [], note);
});

test("a comment behind the note goes first", () => {
  const text =
    "actions:\n  # Above\n  - action: light.turn_on\n    note: Old # Behind it\n";
  assert.deepEqual(
    noteOffers(text, "automation").map(({ comments }) => comments[0].text),
    ["# Behind it"],
  );
  assert.equal(
    kept(kept(text)),
    "actions:\n  - action: light.turn_on\n    note: |-\n      Old\n      Behind it\n      Above\n",
  );
  assert.equal(
    kept(
      "actions:\n  - action: light.turn_on\n    note: |- # Behind it\n      Old\n    data: {}\n",
    ),
    "actions:\n  - action: light.turn_on\n    note: |-\n      Old\n      Behind it\n    data: {}\n",
  );
});

test("a comment behind a value goes to the item it is in", () => {
  const text = `triggers:
  - trigger: state # When it changes
    entity_id: light.hall
conditions:
  - condition: or
    conditions:
      - condition: state
        entity_id: light.hall
        state: "on" # Only when it is on
actions:
  - choose:
      - conditions: []
        sequence:
          - delay: 5 # Give it a moment
    default: # Nothing else fits
      - stop: Done
  - action: light.turn_on
    data:
      transition: 2 # Slowly
      brightness: 50 # Not too bright`;
  const result = parse(kept(text));
  assert.equal(result.triggers[0].note, "When it changes");
  assert.equal(result.conditions[0].note, undefined);
  assert.equal(result.conditions[0].conditions[0].note, "Only when it is on");
  assert.equal(result.actions[0].note, "Nothing else fits");
  assert.equal(
    result.actions[0].choose[0].sequence[0].note,
    "Give it a moment",
  );
  assert.equal(result.actions[1].note, "Slowly\nNot too bright");
  assert.doesNotMatch(kept(text), /#/);
});

test("no offer where it is not clear what a comment is about", () => {
  for (const text of [
    // Closes the step above it, or opens the one below.
    "actions:\n  - if: []\n    then:\n      - delay: 5\n      # Something here\n  - delay: 6\n",
    "actions:\n  # Something here\n\n  - delay: 5\n",
    "actions:\n  - delay: 5\n  # Something here\n",
    "actions:\n  - action: light.turn_on\n    # Something here\n    data: {}\n",
    // Continues on the next line.
    "actions:\n  - delay: 5 # Something here\n             # that goes on\n",
    // The dash is all there is on the line.
    "actions:\n  - # Something here\n    delay: 5\n",
    // Nothing here can hold a note.
    "alias: Hall # Something here\nactions: []\n",
    "alias: Hall\n# Something here\nactions: []\n",
    "actions: # Something here\n  - delay: 5\n",
    "actions:\n  # Something here\n  - {delay: 5}\n",
    'actions:\n  # Something here\n  - "{{ true }}"\n',
    "triggers:\n  # Something here\n  - triggers: []\n",
    "actions:\n  # Something here\n  - &step\n    delay: 5\n  - *step\n",
    "actions:\n  # Something here\n  - unknown: 5\n",
    // Not something to change while it cannot be read.
    "actions:\n  # Something here\n  - delay: 5\n  - [\n",
  ])
    assert.deepEqual(noteOffers(text, "automation"), [], text);
});

test("only automations and scripts keep notes", () => {
  const text =
    "# Something here\nsequence:\n  # Something here\n  - delay: 5\n";
  assert.equal(noteOffers(text, "script").length, 2);
  assert.deepEqual(noteOffers(text, "scene"), []);
  assert.deepEqual(noteOffers(text, "dashboard"), []);
});

test("a comment at the top becomes the description when there is none", () => {
  assert.equal(
    kept("# Turns on the hall\n# at night\n\nalias: Hall\ntriggers: []\n"),
    "alias: Hall\ndescription: |-\n  Turns on the hall\n  at night\ntriggers: []\n",
  );
  assert.equal(
    kept('# The hall\nalias: Hall\ndescription: ""\nmode: single\n'),
    "alias: Hall\ndescription: The hall\nmode: single\n",
  );
  assert.equal(
    kept("# The hall\nalias: Hall\ndescription:\n"),
    "alias: Hall\ndescription: The hall\n",
  );
  assert.equal(
    kept("# The hall\nuse_blueprint:\n  path: hall.yaml\n"),
    "description: The hall\nuse_blueprint:\n  path: hall.yaml\n",
  );
  for (const text of [
    "# The hall\nalias: Hall\ndescription: Taken\n",
    "# alias: Old name\nalias: Hall\n",
    "# The hall\n---\nalias: Hall\n",
  ])
    assert.deepEqual(noteOffers(text, "automation"), [], text);
});

test("nothing but the notes changes, in one go, with its own line ends", () => {
  const text = `# The hall
alias: Hall

triggers:
  # Any of these
  - trigger: state
    entity_id: light.hall
  - platform: time # Older spelling
    at: "10:00"
conditions:
  # Dark enough
  condition: numeric_state
  entity_id: sensor.light
  below: 5
actions:
  # Several at once
  - parallel:
      # The first
      - action: light.turn_on
      -
        # Second one
        action: light.turn_off
  # entity_id: light.old
  - repeat:
      count: 2
      sequence:
        # Over and over
        - delay: 1
    # stays here
  # And the last
  - stop: Done`;
  for (const source of [text, text.replaceAll("\n", "\r\n")]) {
    const result = kept(source);
    assert.equal(result.includes("\r"), source.includes("\r"));
    assert.equal(/(?<!\r)\n/.test(result), !source.includes("\r"));

    const without = parseDocument(result);
    assert.equal(without.errors.length, 0);
    const value = without.toJS();
    const notes: string[] = [];
    (function strip(node: unknown) {
      if (!node || typeof node !== "object") return;
      const map = node as Record<string, unknown>;
      for (const key of ["note", "description"])
        if (key in map) {
          notes.push(String(map[key]));
          delete map[key];
        }
      Object.values(map).forEach(strip);
    })(value);
    assert.deepEqual(value, parse(source));
    assert.deepEqual(notes, [
      "The hall",
      "Any of these",
      "Older spelling",
      "Dark enough",
      "Several at once",
      "The first",
      "Second one",
      "Over and over",
      "And the last",
    ]);
    assert.match(result, /# entity_id: light\.old/);
    assert.match(result, /# stays here/);
  }
});

test("twice the comments cost twice the reading", (context) => {
  // How many characters are cut into lines, to know what line something is on.
  let characters = 0;
  const { split } = String.prototype;
  context.mock.method(
    String.prototype,
    "split",
    function (this: string, ...given: Parameters<typeof split>) {
      characters += this.length;
      return split.apply(this, given);
    },
  );
  const costs = (actions: number) => {
    characters = 0;
    const text =
      "actions:\n" +
      "  # Turn on the light\n  - action: light.turn_on # At night\n".repeat(
        actions,
      );
    assert.equal(noteOffers(text, "automation").length, 2 * actions);
    return characters / text.length;
  };

  assert.equal(Math.round(costs(1000)), Math.round(costs(100)));
});
