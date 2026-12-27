import assert from "node:assert/strict";
import test from "node:test";

import {
  readShown,
  trustIn,
} from "../../../../src/editor/dashboards/live-preview/shown.ts";

const read = (text: string, file = false) =>
  readShown(text, { file }).root.value as any;
const cardsOf = (text: string) =>
  read(`views:\n  - cards:\n${text}`).views[0].cards;

test("what is in another file gets a stand-in, and a secret its name", () => {
  const [lamp, half, secret] = cardsOf(`      - !include lamp.yaml
      - type: entities
        entities: !include rows.yaml
      - type: markdown
        content: !secret greeting
`);
  assert.deepEqual(
    [lamp, half].map(({ type, reason, source }) => [type, reason, source]),
    [
      ["custom:spook-draft-part", "include", "!include lamp.yaml"],
      ["custom:spook-draft-part", "include", "!include rows.yaml"],
    ],
  );
  assert.deepEqual(secret, { type: "markdown", content: "!secret greeting" });
});

test("an anchor shows what it stands for", () => {
  const cards = cardsOf(`      - &lamp
        type: tile
        entity: light.a
      - *lamp
      - <<: *lamp
        entity: light.b
`);
  assert.deepEqual(
    cards.map((card: any) => [card.type, card.entity]),
    [
      ["tile", "light.a"],
      ["tile", "light.a"],
      ["tile", "light.b"],
    ],
  );
});

test("aliases in aliases stop in time", () => {
  let text = "a0: &a0 [x, x]\n";
  for (let index = 1; index < 40; index++)
    text += `a${index}: &a${index} [*a${index - 1}, *a${index - 1}]\n`;
  assert.throws(() => read(text + "views: []\n"), /aliases/);
});

test("a file reads plain words the way Home Assistant reads a file", () => {
  const text = "views:\n  - cards:\n      - type: markdown\n        big: on\n";
  assert.equal(read(text, true).views[0].cards[0].big, true);
  assert.equal(read(text).views[0].cards[0].big, "on");
});

test("a badge and the title of a section look like Home Assistant has them", () => {
  const { views } = read(`views:
  - badges:
      - light.bed
    sections:
      - title: Lights
        cards: []
`);
  assert.deepEqual(views[0].badges, [
    { type: "entity", entity: "light.bed", show_name: true },
  ]);
  assert.deepEqual(views[0].sections[0].cards, [
    { type: "heading", heading: "Lights" },
  ]);
});

test("what is no dashboard, or has a mistake in it, is not shown", () => {
  for (const text of ["", "- a\n", "views: [", "views:\n views:\n - x: 1\n  y"])
    assert.throws(() => read(text), text);
});

const address = "https://a.example/x.png";
const held = (text: string, saved: string[] = []) =>
  readShown(text, { file: false, trusted: trustIn(saved) });

test("what waits leaves the rest of the dashboard alone", () => {
  const one = held(`views:
  - &first
    title: Hall
    cards: [{ type: picture, image: "${address}" }]
  - *first
  - title: Attic
    background: "${address}"
    sections:
      - &second { type: grid, cards: [{ type: picture, image: "${address}" }] }
      - *second
`);
  const { views } = one.root.value as any;
  assert.equal(one.held, true);
  assert.doesNotMatch(JSON.stringify(one.root.value), /a\.example/);
  assert.equal(views.length, 3);
  assert.equal(views[1].cards[0].reason, "held");
  assert.equal(views[2].title, "Attic");
  assert.equal(views[2].background, undefined);
  assert.equal(views[2].sections[1].cards[0].reason, "held");
});

test("a dashboard that makes itself up can wait as a whole", () => {
  const text = `strategy: { type: "custom:mine", image: "${address}" }\n`;
  const { root } = held(text);
  assert.equal((root.value as any).views[0].cards[0].reason, "held");
  assert.deepEqual(held(text, [text]).root.value, read(text));
});

test("templates of a custom card count where it keeps them", () => {
  const text = (code: string) =>
    `button_card_templates: { a: { name: "${code}" } }\nviews: []\n`;
  const saved = text("[[[ one ]]]");
  assert.equal(held(saved, [saved]).held, false);
  const { root, held: waits } = held(text("[[[ two ]]]"), [saved]);
  assert.equal(waits, true);
  assert.deepEqual(root.value, { views: [] });
});

test("a new template is shown, and known for what it can do", () => {
  const text = (name: string) =>
    `views: [{ cards: [{ type: markdown, content: "{{ ${name} }}" }] }]\n`;
  const saved = [text("one"), "views: ["];
  const known = held(text("one"), saved);
  const fresh = held(text("two"), saved);
  assert.deepEqual([known.held, known.unsure], [false, false]);
  assert.deepEqual([fresh.held, fresh.unsure], [false, true]);
  assert.match(JSON.stringify(fresh.root.value), /two/);
});

test("where the saved dashboard loads from is known", () => {
  const cards = `[{ type: picture, image: "${address}" }, { type: markdown, content: "[a](https://b.example)" }]`;
  assert.deepEqual(trustIn([`views: [{ cards: ${cards} }]`]).origins, [
    "https://a.example",
  ]);
});
