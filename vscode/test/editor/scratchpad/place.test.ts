import assert from "node:assert/strict";
import test from "node:test";

import {
  lookFor,
  onInput,
  placeAt,
  writeAt,
} from "../../../src/editor/scratchpad/place.ts";

const around = (written: string) =>
  `# My lights\n- alias: "Hall"\n  mode: single\n  data:\n    before: 5\n    message: ${written}\n    after: !input lamp\n- alias: Other\n`;

function put(text: string, template: string) {
  const place = placeAt(text, text.indexOf("{{"));
  assert.ok(place);
  const edit = writeAt(text, place, template);
  assert.ok(edit, "nothing to write for " + JSON.stringify(template));
  const result = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  const after = placeAt(result, result.indexOf("{{", edit.start - 1));
  assert.equal(after?.value, template);
  return result;
}

test("one line keeps the quotes it had", () => {
  assert.equal(
    put(around(`"{{ states('sun.sun') }}"`), `{{ states("a.b") ~ 'x' }}`),
    around(`"{{ states(\\"a.b\\") ~ 'x' }}"`),
  );
  assert.equal(
    put(around(`'{{ states("sun.sun") }}'`), `{{ states('a.b') }}`),
    around(`'{{ states(''a.b'') }}'`),
  );
  assert.equal(
    put(around(`Light {{ x }}`), `Light {{ y }}`),
    around(`Light {{ y }}`),
  );
});

test("text without quotes gets them when it needs them", () => {
  assert.equal(
    put(around(`Light {{ x }}`), `{{ "Light" ~ x }}`),
    around(`'{{ "Light" ~ x }}'`),
  );
});

test("a word that Home Assistant does not read as text gets quotes", () => {
  const text = around("Good {{ x }}");
  const place = placeAt(text, text.indexOf("{{"))!;
  for (const [template, written] of [
    ["off", '"off"'],
    ["12:30", '"12:30"'],
    ["yes", '"yes"'],
    ["5", '"5"'],
    ["Good night", "Good night"],
  ])
    assert.equal(writeAt(text, place, template)?.text, written);
});

test("several lines become a block behind the key, with the comment", () => {
  assert.equal(
    put(around(`"{{ x }}" # why`), "{% if x %}\n  {{ x }}\n{% endif %}"),
    around("|- # why\n      {% if x %}\n        {{ x }}\n      {% endif %}"),
  );
});

test("between brackets it stays quoted", () => {
  const text = `data: { message: "{{ x }}", other: 1 }\n`;
  assert.equal(
    put(text, "{{ x }}\n{{ y }}"),
    `data: { message: "{{ x }}\\n{{ y }}", other: 1 }\n`,
  );
});

test("a literal block keeps its indentation, sign and comment", () => {
  const block = (body: string, sign = "|") =>
    around(`${sign} # note\n${body}`).replace(/\n\n {4}after/, "\n    after");
  assert.equal(
    put(block("         {{ a }}\n         {{ b }}"), "{{ a }}\n\n{{ c }}\n"),
    block("         {{ a }}\n\n         {{ c }}"),
  );
  assert.equal(
    put(block("         {{ a }}\n         {{ b }}"), "{{ a }}"),
    block("         {{ a }}", "|-"),
  );
});

test("a folded block keeps the breaks of the lines that did not change", () => {
  const text = around(
    ">-\n      {{ one }}\n      and {{ two }}\n\n      {% if x %}\n        {{ three }}\n      {% endif %}",
  );
  assert.equal(
    put(text, "{{ one }} and {{ two }}\n{% if x %}\n  {{ four }}\n{% endif %}"),
    text.replace("three", "four"),
  );
});

test("a template that starts with spaces says so", () => {
  const written = put(around("|-\n      {{ a }}"), "  {{ a }}\n{{ b }}");
  assert.match(written, /message: \|2-\n/);
});

test("Windows line endings stay Windows line endings", () => {
  const text = around(`"{{ x }}"`).replaceAll("\n", "\r\n");
  const place = placeAt(text, text.indexOf("{{"))!;
  const edit = writeAt(text, place, "{{ x }}\r\n{{ y }}")!;
  assert.equal(edit.text, "|-\r\n      {{ x }}\r\n      {{ y }}");

  const block = around("|\n      {{ x }}\n      {{ y }}\n").replaceAll(
    "\n",
    "\r\n",
  );
  const found = placeAt(block, block.indexOf("{{"))!;
  assert.equal(found.value.replaceAll("\r\n", "\n"), "{{ x }}\n{{ y }}\n");
  const next = writeAt(block, found, "{{ z }}\n")!;
  assert.equal(next.text, "|\r\n      {{ z }}\r\n");
});

test("Japanese and emoji stay readable", () => {
  assert.equal(
    put(around(`"{{ x }}"`), "{{ '照明 💡' }}"),
    around(`"{{ '照明 💡' }}"`),
  );
});

test("the end of a file without a line break", () => {
  for (const template of ["{{ a }}\n{{ b }}", "{{ a }}\n{{ b }}\n", "{{ b }}"])
    for (const text of [`x: "{{ a }}"`, "x: |\n  {{ a }}", "- >-\n  {{ a }}"])
      put(text, template);
});

test("text that no block can hold is escaped", () => {
  assert.match(put(around(`"{{ x }}"`), "{{ x }}\n\u0007"), /\\u0007/);
});

test("an emptied template is an empty text", () => {
  const text = around("|\n      {{ x }}");
  const edit = writeAt(text, placeAt(text, text.indexOf("{{"))!, "")!;
  assert.equal(edit.text.trimEnd(), '""');
});

test("a whole text goes along, a tag does not", () => {
  const text = around(`Good {{ x }}, everybody`);
  assert.equal(
    placeAt(text, text.indexOf("Good"))?.value,
    "Good {{ x }}, everybody",
  );
  assert.equal(placeAt(text, text.indexOf("lamp")), undefined);
  assert.equal(onInput(text, text.indexOf("lamp")), true);
  assert.equal(onInput(text, text.indexOf("!input")), true);
  assert.equal(onInput(text, text.indexOf("Good")), false);
});

test("a place is found back after other edits, and never by guessing", () => {
  const text = around(`"{{ x }}"`);
  const from = placeAt(text, text.indexOf("{{"))!;
  const moved = "- alias: First\n" + text;
  const look = lookFor(moved, from);
  assert.ok("place" in look);
  assert.equal(look.place.start, from.start + 15);

  assert.ok("place" in lookFor(around(`'{{ x }}'`), from));
  const changed = lookFor(around(`"{{ y }}"`), from);
  assert.ok("changed" in changed);
  assert.equal(changed.changed.value, "{{ y }}");
  assert.deepEqual(lookFor("- alias: Other\n", from), { gone: true });
  assert.deepEqual(lookFor(text + "  x: [", from), { unreadable: true });

  // The next in the list is another automation, not this one with other text.
  const next = lookFor(around(`"{{ y }}"`).replace("Hall", "Attic"), {
    ...from,
    start: 0,
  });
  assert.deepEqual(next, { gone: true });

  // Two that read the same: only the one on the same way counts.
  const twice = `a:\n  x: "{{ x }}"\nb:\n  x: "{{ x }}"\n`;
  const second = placeAt(twice, twice.lastIndexOf("{{"))!;
  const other = lookFor("c: 1\n" + twice, second);
  assert.ok("place" in other);
  assert.equal(other.place.path[0], "b");
});

test("another field that says the same is not the place", () => {
  const item = (title: string, message: string) =>
    `- alias: Hall\n  data:\n${title}    message: ${message}\n`;
  const same = `"{{ x }}"`;
  const text = item(`    title: ${same}\n`, same);
  const title = placeAt(text, text.indexOf("{{"))!;

  // Somebody typed in the title, and the message still says the same.
  const typed = item(`    title: "{{ y }}"\n`, same);
  for (const start of [title.start, 0]) {
    const look = lookFor(typed, { ...title, start });
    assert.ok("changed" in look);
    assert.equal(look.changed.path.at(-1), "title");
  }

  // The title is gone, or all of its automation.
  assert.deepEqual(lookFor(item("", same), { ...title, start: 0 }), {
    gone: true,
  });
  const other = text.replace("Hall", "Attic").replace("message", "text");
  assert.deepEqual(lookFor(other, { ...title, start: 0 }), { gone: true });

  // Of two cards that say the same, one changed and stayed where it was.
  const cards = (first: string) =>
    `cards:\n- content: ${first}\n- content: ${same}\n`;
  const card = placeAt(cards(same), cards(same).indexOf("{{"))!;
  const look = lookFor(cards(`"{{ y }}"`), card);
  assert.ok("changed" in look);
  assert.equal(look.changed.start, card.start);
});

test("a template goes along with what it is in", () => {
  const steps = (more: string, indent = "") =>
    `- id: "1"\n  actions:\n${more}${indent}    - data:\n${indent}        message: "{{ x }}"\n`;
  const from = placeAt(steps(""), steps("").indexOf("{{"))!;
  for (const now of [
    // One step more above it, or a block around it.
    steps(`    - data:\n        message: "{{ y }}"\n`),
    steps(`    - if: "{{ z }}"\n      then:\n`, "    "),
  ]) {
    const look = lookFor(now, { ...from, start: 0 });
    assert.ok("place" in look);
    assert.equal(look.place.start, now.indexOf(`"{{ x }}"`));
  }
});
