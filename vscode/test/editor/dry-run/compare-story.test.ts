import assert from "node:assert/strict";
import test from "node:test";

import { compareStory } from "../../../src/editor/dry-run/compare-story.ts";
import type { Where } from "../../../src/editor/dry-run/subject.ts";
import {
  home,
  known,
  lines,
  pretending,
  type Raw,
  runAnswer,
  turnsOn,
  walk,
} from "./told.ts";

function compared(
  compared: Raw,
  runs: { saved?: Raw; draft?: Raw } = {},
  { where = "draft", loaded = true }: { where?: Where; loaded?: boolean } = {},
) {
  const answer = runAnswer(runs.draft, {
    saved: { there: true, same: false, loaded, revision: "1" },
    saved_run: walk(runs.saved),
    compared,
  });
  return compareStory(
    answer,
    { saved: {}, now: {} },
    known(answer).speak,
    pretending(),
    where,
  );
}

test("only what differs is told, with the saved version first", () => {
  const both = turnsOn("action/0");
  const only = turnsOn("action/1", "light.stairs");
  const one = compared(
    {
      same: false,
      differences: [{ what: "only", in: "draft", draft: "action/1" }],
    },
    { saved: { steps: [both] }, draft: { steps: [both, only] } },
  );
  assert.equal(one.result, "With these values, they do not do the same.");
  assert.equal(one.rows.length, 1);
  const [saved, draft] = lines(one.rows[0]);
  assert.equal(saved, "Saved: Does not do this.");
  assert.match(draft, /^Draft: Would turn on Stairs light\./);
  assert.deepEqual(one.rows[0].line, { step: "action/1" });
});

const inLoop = "action/0/repeat/sequence/0";
const rounds = (...lights: string[]): Raw => ({
  steps: [
    {
      kind: "repeat",
      path: "action/0",
      repeat: "count",
      times: lights.length,
      walked: lights.length,
    },
    ...lights.map((id, index) => ({
      ...turnsOn(inLoop, id),
      rounds: [index + 1],
    })),
  ],
});

test("in a loop, the first round that differs is told", () => {
  const one = compared(
    {
      same: false,
      differences: [{ what: "step", saved: inLoop, draft: inLoop }],
    },
    {
      saved: rounds("light.hallway", "light.hallway"),
      draft: rounds("light.hallway", "light.stairs"),
    },
  );
  const [saved, draft] = lines(one.rows[0]);
  assert.match(saved, /^Saved: In round 2: Would turn on Hallway light\./);
  assert.match(draft, /^Draft: In round 2: Would turn on Stairs light\./);
});

test("a loop that goes round more often does the same more often", () => {
  const one = compared(
    {
      same: false,
      differences: [{ what: "only", in: "draft", draft: inLoop }],
    },
    {
      saved: rounds("light.hallway"),
      draft: rounds("light.hallway", "light.hallway"),
    },
  );
  const [saved, draft] = lines(one.rows[0]);
  assert.equal(saved, "Saved: Does this less often.");
  assert.match(draft, /^Draft: Would turn on Hallway light\./);
});

test("a step in a script goes to the step that calls it", () => {
  const path = "action/0/script.wake/sequence/0";
  const one = compared(
    { same: false, differences: [{ what: "only", in: "draft", draft: path }] },
    { draft: { steps: [turnsOn(path)] } },
  );
  assert.deepEqual(one.rows[0].line, { step: "action/0" });
});

test("no difference is only about these values", () => {
  const same = compared({ same: true, differences: [] });
  assert.equal(same.result, "With these values, both do the same.");
  assert.deepEqual(same.rows, []);
  assert.match(same.notes.join(" "), /With other values they can still differ/);

  const unknown = compared({ same: null, differences: [] });
  assert.match(unknown.result, /found no difference, but not everything/);
});

test("a saved version that Home Assistant did not load is not what happens now", () => {
  const one = compared({ same: true, differences: [] }, {}, { loaded: false });
  assert.match(one.notes.join(" "), /has not loaded the saved version/);
});

test("a suggested change is not called a draft", () => {
  const path = "action/0";
  const one = compared(
    { same: false, differences: [{ what: "only", in: "draft", draft: path }] },
    {},
    { where: "suggestion" },
  );
  assert.match(lines(one.rows[0])[1], /^Suggested change: \S/);
});

test("a real comparison has a line for both sides of everything that differs", () => {
  const raw = home.answers.everything;
  const answer = runAnswer({}, raw);
  const one = compareStory(
    answer,
    { saved: {}, now: {} },
    known(answer).speak,
    pretending(),
    "file",
  );
  assert.ok(one.rows.length > 3);
  for (const row of one.rows) {
    const [saved, now] = lines(row);
    assert.match(saved, /^Saved: \S/);
    assert.match(now, /^This file: \S/);
    assert.doesNotMatch(saved + now, /\{\d\}|undefined|\[object/);
  }
});
