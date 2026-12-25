import assert from "node:assert/strict";
import test from "node:test";

import type { DocumentKind } from "../../../../src/editor/drafts/draft.ts";
import {
  clockDurations,
  clockTime,
  mayChange,
  quotedStates,
  WrittenQuotes,
} from "../../../../src/editor/yaml/line-end/values.ts";
import type { Edit } from "../../../../src/editor/yaml/spans.ts";

type Read = (
  document: { text: string; kind?: DocumentKind },
  line: { start: number; end: number },
) => Edit[];

// ¦ marks the end of the line that was just finished.
function finish(
  marked: string,
  read: Read,
  kind: DocumentKind | undefined = "automation",
) {
  const end = marked.indexOf("¦");
  let text = marked.replaceAll("¦", "");
  const start = text.lastIndexOf("\n", end - 1) + 1;
  if (!mayChange(text.slice(start, end))) return text;
  for (const edit of read({ text, kind }, { start, end }).reverse())
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  return text;
}

const quote: Read = (document, line) =>
  quotedStates(document, line, () => false);

const trigger = "triggers:\n  - trigger: state\n    ";

for (const [name, before, after] of [
  ["on", "to: on¦", 'to: "on"'],
  ["a number", "from: 5¦", 'from: "5"'],
  ["a decimal", "to: -5.50¦", 'to: "-5.50"'],
  ["a time", "to: 12:30¦", 'to: "12:30"'],
  ["a date", "to: 2026-12-22¦", 'to: "2026-12-22"'],
  ["before a comment", "to: off¦ # quiet", 'to: "off" # quiet'],
  ["a list in brackets", "to: [on, home, 5]¦", 'to: ["on", home, "5"]'],
  [
    "a list",
    "to:\n      - on\n      - off¦",
    'to:\n      - "on"\n      - "off"',
  ],
])
  test("a state becomes text: " + name, () => {
    assert.equal(finish(trigger + before, quote), trigger + after);
  });

for (const [name, text] of [
  ["a word", trigger + "to: home¦"],
  ["quoted already", trigger + "to: 'on'¦"],
  ["null, for any state", trigger + "to: null¦"],
  ["an attribute", trigger + "attribute: brightness\n    to: 5¦"],
  ["a tag", trigger + "to: !input on¦"],
  ["another line", trigger + "to: on\n    id: x¦"],
  ["another trigger", "triggers:\n  - trigger: mqtt\n    to: on¦"],
  ["data of an action", "actions:\n  - action: a.b\n    data:\n      to: on¦"],
  ["a limit", "triggers:\n  - trigger: numeric_state\n    above: 5¦"],
])
  test("a value keeps its type: " + name, () => {
    assert.equal(finish(text, quote), text.replace("¦", ""));
  });

test("conditions, steps, cards and scenes have states too", () => {
  const condition = "  - condition: state\n    state: ";
  for (const [kind, before] of [
    ["automation", "conditions:\n" + condition],
    ["script", "sequence:\n" + condition],
    ["dashboard", "visibility:\n" + condition],
    ["scene", "entities:\n  light.hall: "],
    ["scene", "entities:\n  light.hall:\n    state: "],
  ] as const)
    assert.equal(finish(before + "on¦", quote, kind), before + '"on"');
});

test("a state that turns out to be an attribute gets its type back", () => {
  const text = trigger + 'to: "5"\n    attribute: brightness';
  const reading =
    (ours: boolean): Read =>
    (document, line) =>
      quotedStates(document, line, ({ start, end }) => {
        assert.equal(text.slice(start, end), '"5"');
        return ours;
      });
  assert.equal(finish(text + "¦", reading(true)), text.replace('"5"', "5"));
  // Quotes that someone typed stay.
  assert.equal(finish(text + "¦", reading(false)), text);
});

test("quotes that somebody puts back are theirs", () => {
  const written = [{ start: 10, end: 11, text: '"5"' }];
  const write = { rangeOffset: 10, rangeLength: 1, text: '"5"' };
  const quotes = new WrittenQuotes();
  quotes.expect(written);
  quotes.follow([write]);
  quotes.follow([{ rangeOffset: 10, rangeLength: 3, text: "5" }]);
  quotes.follow([write]);
  assert.ok(!quotes.has({ start: 10, end: 13 }));

  // Something else came first, so what was expected did not happen.
  quotes.expect(written);
  quotes.follow([{ rangeOffset: 0, rangeLength: 0, text: "x" }]);
  quotes.follow([write]);
  assert.ok(!quotes.has({ start: 10, end: 13 }));
});

test("the quotes Spook wrote are followed through other changes", () => {
  const change = (start: number, end: number, text: string) => ({
    rangeOffset: start,
    rangeLength: end - start,
    text,
  });
  const quotes = new WrittenQuotes();
  quotes.expect([{ start: 10, end: 11, text: '"5"' }]);
  quotes.follow([]);
  quotes.follow([change(10, 11, '"5"')]);
  assert.ok(quotes.has({ start: 10, end: 13 }));

  // The same text somewhere else is not ours.
  quotes.follow([change(20, 21, '"5"')]);
  assert.ok(!quotes.has({ start: 20, end: 23 }));

  // Something typed above it moves it, something typed below it does not.
  quotes.follow([change(2, 4, "abcd"), change(30, 30, "x")]);
  assert.ok(quotes.has({ start: 12, end: 15 }));

  // Editing the value itself makes it theirs.
  quotes.follow([change(13, 14, "6")]);
  assert.ok(!quotes.has({ start: 12, end: 15 }));
});

for (const [spoken, time] of [
  ["5m", "00:05:00"],
  ["30s", "00:00:30"],
  ["1h30m", "01:30:00"],
  ["1h 30m", "01:30:00"],
  ["90 minutes", "01:30:00"],
  ["1 hour", "01:00:00"],
  ["2 days", "48:00:00"],
  ["10 sec", "00:00:10"],
])
  test("a duration as people say it: " + spoken, () => {
    assert.equal(clockTime(spoken), time);
  });

test("anything else is not a duration", () => {
  for (const value of [
    "",
    "5",
    "m",
    "5x",
    "30m1h",
    "00:05:00",
    "500ms",
    "1.5h",
  ])
    assert.equal(clockTime(value), undefined, value);
});

test("durations are converted where Home Assistant reads them", () => {
  for (const [before, after] of [
    [trigger + "for: ", ""],
    ["conditions:\n  - condition: state\n    for: ", ""],
    ["triggers:\n  - trigger: light.on\n    options:\n      for: ", ""],
    ["actions:\n  - delay: ", ""],
    ['actions:\n  - wait_template: "{{ x }}"\n    timeout: ', " # later"],
  ])
    assert.equal(
      finish(before + "5m¦" + after, clockDurations),
      before + '"00:05:00"' + after,
    );
});

test("other durations stay as they are", () => {
  for (const text of [
    "actions:\n  - action: ntfy.publish\n    data:\n      delay: 5m¦",
    "actions:\n  - delay: 5¦",
    'actions:\n  - delay: "5m"¦',
    "actions:\n  - delay: 5m\n  - delay: 5¦",
  ])
    assert.equal(finish(text, clockDurations), text.replace("¦", ""));
  const card = "type: x\ntimeout: 5m";
  assert.equal(finish(card + "¦", clockDurations, "dashboard"), card);
});

test("most lines are not worth reading the document for", () => {
  for (const line of ["", "actions:", "  - action: light.turn_on", "    id: x"])
    assert.equal(mayChange(line), false, line);
});
