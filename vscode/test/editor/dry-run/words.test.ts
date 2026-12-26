import assert from "node:assert/strict";
import test from "node:test";

import type { Reason } from "../../../src/editor/dry-run/facts.ts";
import { reason } from "../../../src/editor/dry-run/read-answer.ts";
import {
  lasting,
  reasonWords,
  written,
} from "../../../src/editor/dry-run/words.ts";
import { useDutch } from "../../dutch.ts";
import { home } from "./told.ts";

const words = reasonWords({
  entity: (id) => `<${id}>`,
  state: (_id, state) => String(state),
  step: (path) => `[${path}]`,
});

// The home's own words, or what somebody wrote, end the way they do.
const quotes = new Set(["home_assistant", "stop_with_error"]);

test("every reason a home gives is a sentence somebody can read", () => {
  for (const one of home.reasons) {
    const said = words(reason(one));
    assert.match(said, quotes.has(one.code) ? /\S/ : /^\S.*[.”]$/s, one.code);
    assert.doesNotMatch(said, /\{\d\}|undefined|\[object|null|NaN/, one.code);
    // A code is not a word.
    if (one.code.includes("_"))
      assert.ok(!said.includes(one.code), one.code + ": " + said);
  }
});

test("every reason has words of its own language", (context) => {
  const english = home.reasons.map((one) => words(reason(one)));
  useDutch(context);
  home.reasons.forEach((one, index) => {
    if (!quotes.has(one.code))
      assert.notEqual(words(reason(one)), english[index], one.code);
  });
});

test("what something was read through is told from the name to what is behind it", () => {
  const deep = (name: string, because: Reason): Reason => ({
    code: "reads_unknown",
    facts: { name, because },
  });
  const last: Reason = { code: "trigger_data_not_given", facts: {} };
  assert.equal(
    words(deep("who", deep("person", deep("trigger.to_state", last)))),
    "It uses who, which comes from trigger.to_state, and that is not known. " +
      "What the trigger saw is not filled in.",
  );
  assert.equal(
    words(deep("who", last)),
    "It uses who, which is not known. What the trigger saw is not filled in.",
  );
});

test("a value reads the way it is written, and never has a line of its own", () => {
  assert.equal(written(20), "20");
  assert.equal(written("Boo\nboo"), "Boo boo");
  assert.equal(written(""), "(empty)");
  assert.ok(written("a".repeat(5000)).length < 200);
});

test("how long something takes has its unit", () => {
  assert.equal(lasting(120), "2 minutes");
  assert.equal(lasting(90), "1 minute and 30 seconds");
  assert.equal(lasting(0.5), "0.5 seconds");
});
