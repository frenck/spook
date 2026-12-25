import assert from "node:assert/strict";
import test from "node:test";

import { runStory } from "../../../src/editor/dry-run/story.ts";
import {
  home,
  known,
  lines,
  pretending,
  type Raw,
  runAnswer,
  turnsOn,
} from "./told.ts";

function told(run: Raw, more: Raw = {}) {
  const answer = runAnswer(run, more);
  return runStory(answer, {}, known(answer).speak, pretending());
}
const texts = (run: Raw) => told(run).rows.flatMap(lines);

const inLoop = "action/0/repeat/sequence";
const loop = (times: number | null, more: Raw = {}): Raw => ({
  kind: "repeat",
  path: "action/0",
  repeat: "count",
  times,
  walked: times ?? 0,
  ...more,
});
const inRound = (step: Raw, ...rounds: number[]): Raw => ({ ...step, rounds });
const numbers = (count: number) =>
  Array.from({ length: count }, (_, index) => index + 1);
const sends = (path: string, action = "notify.phone"): Raw => ({
  kind: "call_service",
  path,
  call: action,
  verdict: { is: "every_run" },
});
const says = (path: string, message: number): Raw => ({
  ...sends(path),
  data: { value: { message } },
});

test("a loop is one line, and what every round does is told once", () => {
  const one = told({
    steps: [
      loop(10),
      ...numbers(10).map((round) => inRound(sends(`${inLoop}/0`), round)),
      sends("action/1", "notify.tablet"),
    ],
  });
  assert.deepEqual(one.rows.map(lines), [
    [
      "Would do this 10 times.",
      "Every round does the same.",
      "  Would run notify.phone.",
    ],
    ["Would run notify.tablet."],
  ]);
  assert.deepEqual(one.rows[0].rows?.[0].line, { step: `${inLoop}/0` });
});

test("each kind of loop says how it repeats", () => {
  const first = (more: Raw, times: number | null = 2) =>
    texts({ steps: [loop(times, more)] })[0];
  assert.equal(
    first({ repeat: "for_each" }),
    "Would do this for each of 2 items.",
  );
  assert.equal(
    first({ repeat: "while" }),
    "Would repeat this for as long as its conditions pass: 2 times.",
  );
  assert.equal(
    first({ repeat: "until" }, 1),
    "Would repeat this until its conditions pass: 1 time.",
  );
  assert.equal(
    first({ repeat: "while" }, 0),
    "Would skip this, because its conditions do not pass.",
  );
  assert.equal(first({}, 0), "Would skip this, because it repeats 0 times.");
  // How often is not known, and that is not 0 times.
  assert.equal(
    first({ repeat: "until", walked: 3 }, null),
    "Would repeat this until its conditions pass.",
  );
  assert.equal(first({}, null), "Would repeat this.");
});

test("the items of a loop are told, also which of them is not known", () => {
  const why = { code: "drawn", facts: {} };
  const [, items] = texts({
    steps: [
      loop(3, {
        repeat: "for_each",
        items: {
          value: ["hall", null, { room: null }],
          unknown: [
            { at: [1], why },
            { at: [2, "room"], why },
          ],
        },
      }),
    ],
  });
  assert.equal(items, "The items: hall · not known · only partly known");

  const [, many] = texts({
    steps: [loop(12, { repeat: "for_each", items: { value: numbers(12) } })],
  });
  assert.match(many, / · 10 · 2 more$/);
});

test("of many rounds, the ones that stand out are told, and where", () => {
  const steps = numbers(20).flatMap((round) => [
    inRound(says(`${inLoop}/0`, round), round),
    // Only in this one it takes another turn.
    ...(round === 9
      ? [inRound(turnsOn(`${inLoop}/1/then/0`, "light.stairs"), round)]
      : []),
  ]);
  const all = texts({ steps: [loop(20), ...steps] });
  assert.deepEqual(
    all.filter((line) => /ounds? \d/.test(line)),
    [
      "  In round 1:",
      "  In round 2:",
      "  In round 3:",
      "  Rounds 4 to 8 do the same kind of thing, and are not shown one by one.",
      "  In round 9:",
      "  Rounds 10 to 19 do the same kind of thing, and are not shown one by one.",
      "  In round 20:",
    ],
  );
  assert(all.includes("    Would turn on Stairs light."));
  assert.equal(
    all.filter((line) => line === "  Together they would run notify.phone.")
      .length,
    2,
  );
});

test("the round it ends in is told, with the end at its step", () => {
  const steps = numbers(7).map((round) => inRound(sends(`${inLoop}/0`), round));
  const all = texts({
    steps: [loop(null, { walked: 7 }), ...steps],
    end: {
      how: "error",
      at: `${inLoop}/0`,
      rounds: [7],
      error: { code: "action_not_found", facts: { action: "notify.phone" } },
    },
  });
  assert.deepEqual(all.slice(0, 5), [
    "Would repeat this.",
    "It gets to round 7.",
    "  In rounds 1 to 6, the same every time:",
    "    Would run notify.phone.",
    "  In round 7:",
  ]);
  assert.match(all.slice(5).join(" "), /stop with an error/);
  assert.equal(all.filter((line) => /with an error/.test(line)).length, 1);
});

test("a round it stops in before the first step is there as well", () => {
  const all = texts({
    steps: [loop(null, { walked: 2 }), inRound(sends(`${inLoop}/0`), 1)],
    end: {
      how: "cannot_tell",
      at: `${inLoop}/0`,
      rounds: [2],
      why: { code: "too_slow", facts: {} },
    },
  });
  assert.deepEqual(all.slice(4, 6), [
    "  In round 2:",
    "    From here on Spook does not know what happens.",
  ]);
});

test("what was too much to send is never the same every time", () => {
  const all = texts({
    steps: [
      loop(300),
      ...numbers(4).map((round) => inRound(sends(`${inLoop}/0`), round)),
    ],
    limits: ["steps_cut"],
  });
  assert(!all.includes("Every round does the same."));
  // The last one that is there can miss some of its steps.
  assert(all.includes("  In rounds 1 to 3, the same every time:"));
  assert(all.includes("  The rest is too much to show."));
});

test("a loop in a loop has its own rounds", () => {
  const inner = `${inLoop}/0/repeat/sequence/0`;
  const all = texts({
    steps: [
      loop(2),
      ...[1, 2].flatMap((outer) => [
        inRound({ ...loop(outer), path: `${inLoop}/0` }, outer),
        ...numbers(outer).map((round) => inRound(sends(inner), outer, round)),
      ]),
    ],
  });
  assert.deepEqual(all, [
    "Would do this 2 times.",
    "  In round 1:",
    "    Would do this 1 time.",
    "      Would run notify.phone.",
    "  In round 2:",
    "    Would do this 2 times.",
    "    Every round does the same.",
    "      Would run notify.phone.",
  ]);
});

const calls = (action: string, ...runs: Raw[]): Raw => ({
  kind: "call_service",
  path: "action/0",
  call: action,
  entities: runs.map(({ entity_id }) => ({ entity_id, is: "every_run" })),
  runs,
});
const wake = { entity_id: "script.wake", end: { how: "finished" } };
const inWake = "action/0/script.wake/sequence";
const scripts = {
  entities: {
    "light.hallway": { name: "Hallway light", state: "off" },
    "script.wake": { name: "Wake up", state: "off" },
    "script.busy": { name: "Busy", state: "on" },
  },
};
const withScripts = (run: Raw) => told(run, scripts).rows.flatMap(lines);

test("a script is told by its name, with its steps below it", () => {
  const one = told(
    { steps: [calls("script.wake", wake), turnsOn(`${inWake}/0`)] },
    scripts,
  );
  const [row] = one.rows;
  assert.deepEqual(lines(row), [
    "Would run the script Wake up.",
    "  Would turn on Hallway light.",
    "  It is off now.",
  ]);
  // The step is not in this file. The one that calls the script is.
  assert.deepEqual(row.line, { step: "action/0" });
  assert.deepEqual(row.rows?.[0].line, { step: "action/0" });
  assert.equal(one.result, "This would change Hallway light.");
});

test("a script that nobody waits for says so", () => {
  const [first, next, step] = withScripts({
    steps: [calls("script.turn_on", wake), turnsOn(`${inWake}/0`)],
  });
  assert.equal(first, "Would start the script Wake up, and not wait for it.");
  assert.match(next, /happens next to the steps after this one/);
  assert.equal(step, "  Would turn on Hallway light.");

  const turn = withScripts({
    steps: [calls("script.wake", { ...wake, waits: true })],
  });
  assert.equal(
    turn[1],
    "It can be running already. Then it waits until that is done.",
  );
});

test("of several scripts, each has its own steps, or why it does not start", () => {
  const busy = {
    entity_id: "script.busy",
    not_started: {
      code: "script_runs_already",
      facts: { entity_id: "script.busy", mode: "single" },
    },
  };
  const all = withScripts({
    steps: [calls("script.turn_on", busy, wake), turnsOn(`${inWake}/0`)],
  });
  assert.equal(all[0], "Would run script.turn_on for Busy and Wake up.");
  const at = (line: string) => all.indexOf(line);
  assert(at("  Would not start the script Busy.") > 0);
  assert.equal(
    all[at("  Would not start the script Busy.") + 1],
    "  Busy is running already, and its mode is single, so it does not start again.",
  );
  assert(
    at("    Would turn on Hallway light.") >
      at("  Would start the script Wake up, and not wait for it."),
  );
});

test("a script that ends early is not the end of the run", () => {
  const end = {
    how: "error",
    at: `${inWake}/0`,
    error: { code: "action_not_found", facts: { action: "notify.boo" } },
  };
  const one = told(
    {
      steps: [
        calls("script.turn_on", { ...wake, end }),
        sends(`${inWake}/0`, "notify.boo"),
        turnsOn("action/1"),
      ],
    },
    scripts,
  );
  const all = one.rows.flatMap(lines);
  assert(all.includes("  Here this script would stop with an error."));
  assert.equal(lines(one.rows[1])[0], "Would turn on Hallway light.");
  assert.doesNotMatch(one.result, /error/);
});

test("where the run ends inside a script, that is told once", () => {
  const end = {
    how: "cannot_tell",
    at: `${inWake}/1`,
    why: { code: "too_slow", facts: {} },
  };
  const all = withScripts({
    steps: [calls("script.wake", { ...wake, end }), turnsOn(`${inWake}/0`)],
    end,
  });
  assert.equal(all.at(-2), "  From here on Spook does not know what happens.");
  assert.equal(all.filter((line) => /From here on/.test(line)).length, 1);
});

test("a script Spook does not follow says why", () => {
  const end = {
    how: "cannot_tell",
    at: "action/0",
    why: { code: "script_not_opened", facts: { entity_id: "script.wake" } },
  };
  const all = withScripts({
    steps: [calls("script.wake", { ...wake, end })],
    end,
  });
  assert.equal(all[0], "Would run the script Wake up.");
  assert.match(all.join(" "), /does not follow Wake up.*written by hand/);
});

test("a step in a script says what was seen there, and not somewhere else", () => {
  const all = withScripts({
    steps: [calls("script.wake", wake), turnsOn(`${inWake}/0`)],
    looked_at: [
      { step: "action/0", entity_id: "light.hallway", value: "unavailable" },
      { step: `${inWake}/0`, entity_id: "light.hallway", value: "off" },
    ],
  });
  assert(all.includes("  It is off now."));
});

test("a call of a script is not a call that changes nothing", () => {
  const one = told(
    {
      changes: "nothing",
      steps: [
        calls("script.wake", wake),
        { ...turnsOn(`${inWake}/0`), entities: [] },
      ],
    },
    scripts,
  );
  assert.equal(
    one.result,
    "This would change nothing, because no step changes something.",
  );
});

test("the loops and scripts of a real answer read from start to end", () => {
  const answer = runAnswer({}, home.answers.loops_and_scripts);
  const one = runStory(answer, {}, known(answer).speak, pretending());
  const all = [one.result, ...one.rows.flatMap(lines), ...one.notes];
  for (const line of all)
    assert.doesNotMatch(line, /\{\d\}|undefined|\[object|NaN/);
  assert.equal(one.rows.length, 4, "a row for each step of the file");
  assert(all.includes("Would do this for each of 2 items."));
  assert(all.includes("The items: 40 · not known"));
  assert(all.some((line) => line.trim() === "In round 2:"));
});
