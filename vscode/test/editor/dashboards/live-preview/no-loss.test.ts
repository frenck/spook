// Ways to lose YAML that were there once. Each of these either keeps
// everything, or is refused.
import assert from "node:assert/strict";
import test from "node:test";

import { applyEdits } from "../../../../src/editor/dashboards/live-preview/edits.ts";
import { Refusal } from "../../../../src/editor/dashboards/live-preview/refusal.ts";
import {
  readShown,
  trustIn,
} from "../../../../src/editor/dashboards/live-preview/shown.ts";
import { changeText } from "../../../../src/editor/dashboards/live-preview/text-change.ts";
import { difference } from "../../../../src/editor/dashboards/live-preview/typed.ts";
import { draftVersions } from "../../../../src/editor/dashboards/live-preview/versions.ts";

const read = (text: string) => readShown(text, { file: true });

function change(text: string, edit: (config: any) => void) {
  const config = JSON.parse(JSON.stringify(read(text).root.value));
  edit(config);
  return applyEdits(text, changeText(text, read, config).edits);
}

const refused =
  (...reasons: string[]) =>
  (error: unknown) =>
    error instanceof Refusal && reasons.includes(error.reason);

const reverse = ({ views: [view] }: any) => view.cards.reverse();
const copyFirst = ({ views: [view] }: any) => view.cards.push(view.cards[0]);
const dropFirst = ({ views: [view] }: any) => view.cards.shift();

test("a tag never becomes text, also not between brackets", () => {
  for (const value of ["!secret demo", "!include string.yaml"])
    assert.throws(
      () =>
        change(
          `views:\n- cards:\n  - type: tile\n    entity: ${value}\n- cards: [{type: map}]\n`,
          ({ views: [one, two] }) => two.cards.push(one.cards.shift()),
        ),
      refused("unsafe"),
      value,
    );

  assert.equal(
    change("views:\n- cards: [!include card.yaml]\n", copyFirst),
    "views:\n- cards: [!include card.yaml, !include card.yaml]\n",
  );
  assert.equal(
    change(
      "views:\n- cards: [!include a.yaml, !include b.yaml, {type: map}]\n",
      ({ views: [view] }) => view.cards.splice(1, 1),
    ),
    "views:\n- cards: [!include a.yaml, {type: map}]\n",
  );
  // A card that comes back from the page with a tag in it, as text.
  assert.throws(
    () =>
      change("views:\n- cards:\n  - type: map\n", ({ views: [view] }) => {
        view.cards[0].entity = "!secret demo";
      }),
    refused("unsafe"),
  );
});

test("a card moves to an empty list with its tags and its comments", () => {
  assert.equal(
    change(
      "views:\n- cards:\n  # Mine\n  - type: tile\n    entity: !secret demo # so\n- cards: []\n",
      ({ views: [one, two] }) =>
        two.cards.push({ ...one.cards.shift(), name: "A" }),
    ),
    "views:\n- cards: []\n- cards:\n  # Mine\n  - type: tile\n    entity: !secret demo # so\n    name: A\n",
  );
});

test("cards change places in a file with the line ends of Windows", () => {
  const text =
    "views:\n- cards:\n  - type: tile\n    entity: !include string.yaml\n  - type: clock\n";
  const swapped =
    "views:\n- cards:\n  - type: clock\n  - type: tile\n    entity: !include string.yaml\n";
  assert.equal(
    change(text.replaceAll("\n", "\r\n"), reverse),
    swapped.replaceAll("\n", "\r\n"),
  );
});

test("a card that is held back is the same card at another depth", () => {
  const held = (text: string) =>
    readShown(text, { file: true, trusted: trustIn([]) });
  const text =
    'views:\n- cards:\n  - type: picture\n    # Mine\n    image: "https://x.example/a.png"\n- sections:\n  - type: grid\n    cards:\n    - type: map\n';
  const config = structuredClone(held(text).root.value) as any;
  config.views[1].sections[0].cards.push(config.views[0].cards.shift());
  assert.equal(
    applyEdits(text, changeText(text, held, config).edits),
    'views:\n- cards: []\n- sections:\n  - type: grid\n    cards:\n    - type: map\n    - type: picture\n      # Mine\n      image: "https://x.example/a.png"\n',
  );
});

const anchored =
  "views:\n- cards:\n  - &a {type: map}\n  - {<<: *a, type: clock}\n";

test("an anchor is there once, and before what uses it", () => {
  for (const edit of [copyFirst, dropFirst, reverse])
    assert.throws(() => change(anchored, edit), refused("elsewhere"));
  // One that nobody uses can go.
  assert.equal(
    change(
      "views:\n- cards:\n  - &a {type: map}\n  - type: clock\n",
      dropFirst,
    ),
    "views:\n- cards:\n  - type: clock\n",
  );
});

test("what looks the same and is not is not mixed up", () => {
  const views =
    "views:\n- title: A\n  background: !include first.yaml\n- title: A\n  background: !include second.yaml\n";
  assert.throws(
    () => change(views, (config) => config.views.shift()),
    refused("alike"),
  );
  assert.throws(
    () => change(views, (config) => config.views.push(config.views[0])),
    refused("alike"),
  );
  assert.throws(
    () =>
      change(
        'views:\n- cards:\n  - entity: !secret a\n  - entity: "!secret a"\n',
        dropFirst,
      ),
    refused("alike"),
  );
  // One section went from the first view to the second. Or the views changed
  // places: the page cannot tell.
  assert.throws(
    () =>
      change(
        "views:\n- title: A\n  sections:\n  - type: grid\n- title: A\n  background: !include back.yaml\n  sections: []\n",
        ({ views: [one, two] }) => two.sections.push(one.sections.pop()),
      ),
    refused("alike"),
  );
  // Another option in one of them is no doubt about which one it is.
  assert.equal(
    change(views, (config) => (config.views[1].path = "b")),
    views.replace(/A\n(.*second)/, "A\n  path: b\n$1"),
  );
});

test("which of two that look the same moved is not guessed", () => {
  const text =
    "views:\n- title: B\n- title: A\n- title: A\n  background: !include a.yaml\n";
  assert.throws(
    () => change(text, ({ views }) => views.unshift(views.pop())),
    refused("alike"),
  );
});

test("of two that are the same, the one with a comment stays", () => {
  const plain = "  - type: clock\n";
  const noted = "  # keep\n  - type: clock # this\n";
  const top = "views:\n- cards:\n";
  assert.equal(change(top + plain + noted, dropFirst), top + noted);
  assert.equal(change(top + noted + plain, dropFirst), top + noted);
  assert.equal(
    change(top + noted + "  - type: map\n" + plain, ({ views: [view] }) =>
      view.cards.shift(),
    ),
    top + "  - type: map\n" + noted,
  );
  assert.throws(
    () => change(top + noted + "  - type: clock # that\n", dropFirst),
    refused("alike"),
  );
});

test("text keeps its last line break without one at the end of the file", () => {
  for (const title of ["A\n\n", "A\n", "A", "A\nB", "\n"]) {
    const text = "views: []\ntitle: X";
    const after = change(text, (config) => (config.title = title));
    assert.equal(read(after).root.value.title, title, JSON.stringify(after));
  }
  assert.equal(
    change("views: []\ntitle: X", (config) => (config.title = "Home")),
    "views: []\ntitle: Home",
  );
});

test("a text that ends without a line break does not get one", () => {
  assert.equal(
    change("views: []\nnote: |\n  A\n  B", (config) => (config.title = "X")),
    "views: []\nnote: |-\n  A\n  B\ntitle: X",
  );
});

test("a comment behind the sign of a text over more lines stays", () => {
  const text = "views: []\ntitle: | # keep\n  A\n";
  assert.equal(
    change(text, (config) => (config.title = "B\n")),
    "views: []\ntitle: | # keep\n  B\n",
  );
  assert.equal(
    change(text, (config) => (config.title = "B")),
    "views: []\ntitle: |- # keep\n  B\n",
  );
});

test("a comment behind the dash of a card is no reason to refuse", () => {
  const text =
    "views:\n- cards:\n  - # Lights\n    type: tile\n    entity: light.a\n  - type: map\n";
  assert.equal(
    change(text, reverse),
    "views:\n- cards:\n  - type: map\n  - # Lights\n    type: tile\n    entity: light.a\n",
  );
  assert.equal(
    change(text, ({ views: [view] }) => (view.cards[0].entity = "light.b")),
    text.replace("light.a", "light.b"),
  );
});

test("an option without a value can be added", () => {
  assert.equal(
    read(change("views: []\n", (config) => (config.icon = null))).root.value
      .icon,
    null,
  );
});

test("a comment behind a value stays there when that gets more lines", () => {
  assert.equal(
    change(
      "views:\n- cards: [] # mine\n  label: a # b\n",
      ({ views: [view] }) => {
        view.cards.push({ type: "map" });
        view.label = "One\nTwo";
      },
    ),
    "views:\n- cards: # mine\n  - type: map\n  label: |- # b\n    One\n    Two\n",
  );
});

test("a value is written the way Home Assistant reads it", () => {
  assert.throws(
    () => change("views: []\ntitle: !!str A\n", (config) => (config.title = 1)),
    refused("unsafe"),
  );
  assert.equal(
    change("views: []\ntitle: !!str 12\n", (config) => {
      assert.equal(config.title, "12");
      config.title = "13";
    }),
    'views: []\ntitle: !!str "13"\n',
  );
  for (const [title, written] of [
    ["x\u2028y", '"x\\u2028y"'],
    ["x\u0085y", '"x\\u0085y"'],
    ["x\ufeffy\u2029\n", '"x\\ufeffy\\u2029\\n"'],
    ["x\u007f", '"x\\u007f"'],
  ])
    assert.equal(
      change("views: []\ntitle: X\n", (config) => (config.title = title)),
      `views: []\ntitle: ${written}\n`,
    );
});

test("quotes stay between brackets as well", () => {
  assert.equal(
    change(
      `views: [{title: "Old", icon: 'a', path: b}]\n`,
      ({ views: [view] }) =>
        Object.assign(view, { title: "New", icon: "it's", path: "c" }),
    ),
    `views: [{title: "New", icon: 'it''s', path: c}]\n`,
  );
});

// One draft, and what happens to it on both sides.
function draft(text: string) {
  const versions = draftVersions(true);
  let version = versions.add(text);
  const at = {
    get text() {
      return text;
    },
    type(next: string) {
      versions.typed([difference(text, next)]);
      text = next;
    },
    // The page has what is in VS Code now.
    shows: () => (version = versions.add(text)),
    config: () => structuredClone(version.shown.root.value) as any,
    save(config: unknown) {
      const before = text;
      const edits = versions.change(version.number, config, before);
      at.typeAll(edits);
      versions.changed(version.number, before, edits, text);
      return text;
    },
    typeAll(edits: readonly { start: number; end: number; text: string }[]) {
      versions.typed([...edits].reverse());
      text = applyEdits(text, edits);
    },
  };
  return at;
}

const noted = `views:
- cards:
  # Above the couch
  - type: tile
    entity: 'light.couch' # the big one
    name: !secret name
  - !include card.yaml
  - type: map
`;

test("of two that look the same, the one in its place stays there", () => {
  assert.equal(
    change(
      "views:\n- title: A\n  cards: [type: map]\n- title: B # b\n- title: A # a\n",
      ({ views: [one, two] }) => {
        two.cards = one.cards;
        delete one.cards;
      },
    ),
    "views:\n- title: A\n- title: B # b\n  cards:\n  - type: map\n- title: A # a\n",
  );
});

test("undo brings back the YAML as it was, also after typing elsewhere", () => {
  const typings: [string, (text: string) => string][] = [
    ["above", (text) => "# mine\n" + text],
    ["below", (text) => text + "# mine\n"],
    ["a comment", (text) => text.replace("type: map", "type: map # mine")],
  ];
  for (const [name, typed] of typings)
    for (const index of [0, 1]) {
      const at = draft(noted);
      const before = at.config();
      const without = at.config();
      without.views[0].cards.splice(index, 1);
      at.save(without);
      at.shows();
      at.type(typed(at.text));
      at.shows();
      assert.equal(at.save(before), typed(noted), `${name} ${index}`);

      // And once more.
      at.shows();
      const again = at.save(without);
      assert.doesNotMatch(again, index ? /include/ : /couch/);
      assert.match(again, /# mine/);
      at.shows();
      assert.equal(at.save(before), typed(noted), `${name} ${index} again`);
    }
});

test("undo after something else on the page changed puts back that card", () => {
  const at = draft(noted);
  const without = at.config();
  const [card] = without.views[0].cards.splice(0, 1);
  // Typed just before, and not on the page yet.
  at.type(at.text + "title: Home\n");
  at.save(without);
  at.shows();
  const back = at.config();
  back.views[0].cards.unshift(card);
  assert.equal(at.save(back), noted + "title: Home\n");
});

test("an old change does not land on another field", () => {
  const at = draft("views: [{title: A, path: a}]\n");
  const config = at.config();
  config.views[0].title = "B";
  at.type(at.text.replace("title", "icon"));
  assert.throws(() => at.save(config), refused("moved_on"));
});

test("an old change does not break an alias that is new", () => {
  const at = draft("views:\n- title: &a A\n- title: B\n");
  const config = at.config();
  config.views.shift();
  at.type(at.text + "- title: *a\n");
  assert.throws(() => at.save(config), refused("moved_on"));

  const other = draft("views:\n- title: &a A\n- title: B\n");
  const changed = other.config();
  changed.views[0].title = "C";
  other.type(other.text + "- title: *a\n");
  assert.throws(() => other.save(changed), refused("moved_on"));
});

test("typing in one of two that looked the same tells them apart", () => {
  const at = draft("views:\n- title: A\n- title: A\n");
  const config = at.config();
  config.views.shift();
  at.type(at.text.replace("A", "Z"));
  assert.throws(() => at.save(config), refused("moved_on"));
});

test("which of two that looked the same moved is not a guess", () => {
  const at = draft("views:\n- title: A\n- title: B\n- title: A\n");
  const config = at.config();
  config.views.unshift(config.views.pop());
  at.type(at.text.replace("A", "Z"));
  assert.throws(() => at.save(config), refused("moved_on"));
});

test("a text that changed without a word of it is newer all the same", () => {
  const versions = draftVersions(true);
  const text = "views: [{title: A, path: a}]\n";
  const { number, shown } = versions.add(text);
  const config = structuredClone(shown.root.value) as any;
  config.views[0].title = "B";
  assert.throws(
    () => versions.change(number, config, text.replace("A", "Z")),
    refused("moved_on"),
  );
});

test("a dashboard that waits as a whole does not change", () => {
  const held = (text: string) =>
    readShown(text, { file: true, trusted: trustIn([]) });
  const text = 'strategy: { type: "custom:a", image: "https://a.example" }\n';
  const config = structuredClone(held(text).root.value) as any;
  config.views.push({ title: "New" });
  assert.throws(() => changeText(text, held, config), Refusal);
});

test("hundreds of cards that all change at once are too much", () => {
  const card = (index: number) =>
    `  - { type: tile, entity: light.a${index} }\n`;
  const text =
    "views:\n- cards:\n" +
    Array.from({ length: 600 }, (_, i) => card(i)).join("");
  assert.throws(
    () =>
      change(text, (config: any) => {
        for (const [index, one] of config.views[0].cards.entries())
          one.name = `Lamp ${index}`;
      }),
    (error: unknown) => error instanceof Refusal && error.reason === "too_much",
  );
  // One of them is still one of them.
  assert.equal(
    change(text, (config: any) => {
      config.views[0].cards[300].entity = "light.other";
    }),
    text.replace("light.a300 ", "light.other "),
  );
});
