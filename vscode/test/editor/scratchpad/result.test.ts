import assert from "node:assert/strict";
import test from "node:test";

import {
  listensTo,
  shownResult,
  wholeText,
} from "../../../src/editor/scratchpad/result.ts";
import {
  readSamples,
  recordedSamples,
  withName,
} from "../../../src/editor/scratchpad/samples.ts";

test("every type has a name, and text is not a number", () => {
  for (const [value, type, text] of [
    ["5", "Text · 1 character", "5"],
    [5, "Number", "5"],
    [null, "Nothing", "None"],
    [false, "Boolean", "false"],
    [[1, 2], "List · 2 items", "[\n  1,\n  2\n]"],
    [{ a: 1 }, "Mapping · 1 field", '{\n  "a": 1\n}'],
    ["  a\nb ", "Text · 6 characters · 2 lines", "  a\nb "],
    ["照明💡", "Text · 3 characters", "照明💡"],
  ] as const) {
    const shown = shownResult(value);
    assert.equal(shown.type, type);
    assert.equal(shown.text, text);
    assert.equal(shown.cut, "");
    assert.equal(shown.empty, false);
  }
  assert.equal(shownResult("").empty, true);
});

test("a very long result is cut with a count, and whole for the clipboard", () => {
  const long = Array.from({ length: 10_000 }, (_, at) => "line " + at).join(
    "\n",
  );
  const shown = shownResult(long);
  assert.equal(shown.text.split("\n").length, 500);
  assert.equal(shown.cut, "Cut here. 9,500 more lines.");
  assert.equal(wholeText(long), long);

  const wide = shownResult("a".repeat(19_999) + "💡💡");
  assert.equal(wide.text.length, 19_999);
  assert.equal(wide.cut, "Cut here. 4 more characters.");
});

test("it says what makes the result change", () => {
  const none = { all: false, entities: [], domains: [], time: false };
  assert.deepEqual(listensTo(none), ["Nothing in your home"]);
  assert.deepEqual(
    listensTo({ ...none, entities: ["a.b"], domains: ["light"], time: true }),
    ["Entities · a.b", "Domains · light", "Time · every minute"],
  );
  assert.deepEqual(listensTo({ ...none, all: true, domains: ["light"] }), [
    "All entity states",
  ]);
  const many = Array.from({ length: 25 }, (_, at) => "a.b" + at);
  assert.match(listensTo({ ...none, entities: many })[0], /and 5 more$/);
});

test("sample values are YAML or JSON with names", () => {
  assert.deepEqual(readSamples(""), {});
  assert.deepEqual(readSamples("# later\n"), {});
  assert.deepEqual(readSamples("trigger:\n  to_state: { state: on }\nn: 5"), {
    trigger: { to_state: { state: "on" } },
    n: 5,
  });
  assert.deepEqual(readSamples('{"repeat": {"index": 2}}'), {
    repeat: { index: 2 },
  });
  for (const wrong of [
    "just text",
    "- a list",
    "a: [",
    "a: .inf",
    "a: !secret b",
    "a: " + "x".repeat(32_768),
  ])
    assert.throws(() => readSamples(wrong), /YAML or JSON/, wrong);
});

test("a recorded run gives what may be shown of it", () => {
  const run = { run: {}, clock: {} } as never as object;
  const inputs = new Map([
    ["trigger.platform", "state"],
    ["trigger.entity_id", "light.hall"],
  ]);
  assert.deepEqual(
    recordedSamples({ ...run, domain: "automation", inputs } as never),
    { trigger: { platform: "state", entity_id: "light.hall" } },
  );
  assert.deepEqual(
    recordedSamples({
      ...run,
      domain: "script",
      inputs: new Map([["field.speed", 3]]),
    } as never),
    { speed: 3 },
  );
});

test("a name without a value gets a line to fill it in", () => {
  assert.equal(withName("", "trigger"), "trigger: ");
  assert.equal(withName("a: 1", "this"), "a: 1\nthis: ");
  assert.equal(withName("trigger: 1", "trigger"), "trigger: 1");
  assert.equal(withName("a: [", "b"), "a: [");
  assert.equal(withName('{"a": 1}', "b"), 'a: 1\nb: ""\n');
});
