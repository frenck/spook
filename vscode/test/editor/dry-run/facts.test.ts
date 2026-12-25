import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  type Code,
  type DryRunAnswer,
  type Kind,
  placeOf,
  type Step,
  type Value,
  type Worded,
} from "../../../src/editor/dry-run/facts.ts";
import {
  dryRunAnswer,
  reason,
} from "../../../src/editor/dry-run/read-answer.ts";
import { traceRanges } from "../../../src/editor/runs/trace-paths.ts";

// Real answers of a home. tests/dry_run/test_facts_extension.py writes them,
// and fails when a home would answer otherwise.
type Raw = Record<string, unknown>;
const home = JSON.parse(
  await readFile(new URL("home-answers.json", import.meta.url), "utf8"),
) as {
  reasons: { code: string; facts: Raw }[];
  answers: Record<string, Raw & { kind: Kind }>;
};

function read(name: string, changes: Raw = {}) {
  const raw = home.answers[name];
  return dryRunAnswer({ ...raw, ...changes }, raw.kind);
}

function told(answer: DryRunAnswer) {
  assert.equal(answer.told, "run");
  assert(answer.told === "run");
  return answer;
}

function step<K extends Step["kind"]>(answer: DryRunAnswer, kind: K) {
  const found = told(answer).run.steps.find((one) => one.kind === kind);
  assert(found, kind);
  return found as Extract<Step, { kind: K }>;
}

// The run with something in it changed, to read it like that.
function changed(changes: Raw) {
  const run = home.answers.everything.run as Raw;
  return told(read("everything", { run: { ...run, ...changes } })).run;
}

const notTold = { code: "not_told", facts: {} };

test("every reason a home gives is one the extension knows", () => {
  assert(home.reasons.length > 100);
  for (const one of home.reasons) assert.deepEqual(reason(one), one);
});

test("a reason it does not know only says that Spook cannot tell", () => {
  for (const one of [
    undefined,
    "too_slow",
    { code: "of_a_newer_spook", facts: {} },
    { code: "constructor", facts: {} },
    { code: "not_told" },
    // Without what its words need.
    { code: "step_waits", facts: {} },
    { code: "step_waits", facts: { step: 3 } },
    { code: "trigger_disabled", facts: { index: "1" } },
    { code: "fields_not_given", facts: { names: "level" } },
  ])
    assert.deepEqual(reason(one), notTold);

  // The part that is known is still told.
  assert.deepEqual(
    reason({ code: "data_unknown", facts: { because: { code: "new" } } }),
    { code: "data_unknown", facts: { because: notTold } },
  );
});

test("nothing of a real answer is lost on the way", () => {
  for (const [name, raw] of Object.entries(home.answers)) {
    const answer = dryRunAnswer(raw, raw.kind);
    assert.doesNotMatch(JSON.stringify(answer), /not_told/, name);
    if (!raw.run) continue;

    const { run } = told(answer);
    const given = raw.run as Record<string, unknown[]>;
    assert.equal(run.steps.length, given.steps.length);
    assert.equal(run.lookedAt.length, given.looked_at.length);
    assert.equal(run.doors.length, given.doors.length);
    assert.equal(run.mayReach.length, given.may_reach.length);
    assert(run.steps.every(({ kind }) => kind !== "other"));
  }
});

test("a step says what it does, and what is not known of it", () => {
  const answer = read("everything");

  assert.deepEqual(step(answer, "variables").variables, {
    known: "partly",
    value: { level: 20, who: null },
    unknown: [
      {
        at: ["who"],
        why: {
          code: "reads_unknown",
          facts: {
            name: "who",
            because: {
              code: "reads_unknown",
              facts: {
                name: "trigger.to_state",
                because: { code: "trigger_data_not_given", facts: {} },
              },
            },
          },
        },
      },
    ],
    cut: false,
  });

  const call = step(answer, "call_service");
  assert.equal(call.action, "light.turn_on");
  assert.deepEqual(call.data, {
    known: "all",
    value: { brightness: 20 },
    cut: false,
  });
  assert.deepEqual(call.entities, [
    {
      id: "light.hall",
      is: "changes",
      changes: [
        { what: "state", from: "off", to: "on" },
        { what: "brightness", from: null, to: 20 },
      ],
    },
    {
      id: "light.lounge",
      is: "changes",
      changes: [{ what: "brightness", from: 153, to: 20 }],
    },
    { id: "light.porch", is: "skipped_unavailable" },
  ]);

  // The walk stops at the last one. What goes with it is not known, which is
  // something else than a call without anything.
  const { run } = told(answer);
  const last = run.steps.at(-1);
  assert(last?.kind === "call_service");
  assert.equal(last.data?.known, "nothing");
  assert.equal(run.end.how, "cannot_tell");
  assert.equal(run.steps.filter(({ disabled }) => disabled).length, 1);

  assert.equal(step(answer, "choose").takes, 1);
  assert.equal(step(answer, "if").takes, "else");
  assert.equal(step(answer, "delay").seconds, 120);
  assert.equal(step(answer, "wait_template").trueNow, false);
  assert.equal(step(answer, "wait_for_trigger").goesOnAfterTimeout, true);
  assert.equal(step(answer, "event").event, "door_opened");
});

test("a loop says how often it goes round, and each round has its steps", () => {
  const { run } = told(read("loops_and_scripts"));
  const loops = run.steps.filter((one) => one.kind === "repeat");
  assert.deepEqual(
    loops.map(({ by, times, walked }) => [by, times, walked]),
    [
      ["for_each", 2, 2],
      ["until", 2, 2],
      // Whether it goes round at all, depends on what an earlier step did.
      ["while", undefined, 0],
    ],
  );
  assert.equal(loops[0].items?.known, "partly");
  assert.deepEqual(
    loops[1].checked.map(({ path, says }) => [path, says]),
    [["action/1/repeat/until/0", "yes"]],
  );
  assert.deepEqual(
    loops[2].checked.map(({ says }) => says),
    ["unknown"],
  );

  const inside = run.steps.filter(
    ({ path }) => path === "action/0/repeat/sequence/1",
  );
  assert.deepEqual(
    inside.map(({ rounds, endsSequence }) => [rounds, endsSequence?.code]),
    [
      [[1], "ends_this_round"],
      [[2], "ends_this_round"],
    ],
  );
  assert.equal(loops[0].rounds, undefined);

  // Where one ends, and in which round.
  const end = { how: "error", at: "action/0", rounds: [3, 1], error: {} };
  assert.deepEqual(changed({ end }).end, {
    how: "error",
    at: "action/0",
    rounds: [3, 1],
    error: notTold,
  });

  const [odd] = changed({
    steps: [{ kind: "repeat", path: "action/0", repeat: "now and then" }],
  }).steps;
  assert(odd.kind === "repeat");
  assert.deepEqual([odd.by, odd.times, odd.walked], [undefined, undefined, 0]);
});

test("a step that calls a script says what came of it", () => {
  const { run } = told(read("loops_and_scripts"));
  const calls = run.steps.flatMap((one) =>
    one.kind === "call_service" && one.scripts ? [one] : [],
  );
  assert.deepEqual(
    calls.map(({ action, scripts }) => [
      action,
      scripts?.map((one) =>
        one.runs ? [one.id, one.end.how] : [one.id, one.why.code],
      ),
    ]),
    [
      ["script.dim", [["script.dim", "stopped"]]],
      ["script.dim", [["script.dim", "stopped"]]],
      [
        "script.turn_on",
        [
          ["script.busy", "script_runs_already"],
          ["script.dim", "stopped"],
        ],
      ],
    ],
  );

  const [first] = calls[0].scripts ?? [];
  assert(first.runs && first.end.how === "stopped");
  assert.deepEqual(first.end.response, {
    known: "all",
    value: { level: 40 },
    cut: false,
  });

  // Nobody waits for the last one, so its steps happen beside the others.
  const beside = run.steps.filter(({ background }) => background);
  assert.equal(beside.length, 3);
  assert(beside.every(({ path }) => path.startsWith("action/2/script.dim/")));
});

test("a step in a script is never a line of the open file", () => {
  assert.deepEqual(placeOf("action/2/choose/0/sequence/1"), {
    here: "action/2/choose/0/sequence/1",
  });
  assert.deepEqual(placeOf("action/2/script.wake_up/sequence/0"), {
    here: "action/2",
    script: { id: "script.wake_up", path: "sequence/0" },
  });
  // One that calls another: where it is written is in the last one.
  assert.deepEqual(
    placeOf(
      "sequence/0/repeat/sequence/1/script.a/sequence/2/script.b/variables",
    ),
    {
      here: "sequence/0/repeat/sequence/1",
      script: { id: "script.b", path: "variables" },
    },
  );

  // What finds a path of a run in the YAML does not find these at all, also
  // where the script has a step at the same place as the file.
  const text = [
    "sequence:",
    "  - action: script.wake_up",
    "    sequence:",
    "      - action: light.turn_on",
    "  - action: light.turn_off",
  ].join("\n");
  const paths = [
    "sequence/0",
    "sequence/0/script.wake_up",
    "sequence/0/script.wake_up/sequence/0",
    "sequence/1",
  ];
  assert.deepEqual(
    [...traceRanges(text, "script", paths).keys()],
    ["sequence/0", "sequence/1"],
  );
});

test("a condition says yes, no, that it was skipped, or that it is not known", () => {
  const { conditions } = told(read("everything")).run;
  assert(conditions && conditions.says !== "skipped");
  assert.equal(conditions.says, "yes");
  assert.deepEqual(
    conditions.checked.map(({ says }) => says),
    ["yes", "yes", "yes", "skipped"],
  );
  assert.deepEqual(
    conditions.checked[0].parts.map(({ path, says }) => [path, says]),
    [
      ["condition/0/conditions/0", "no"],
      ["condition/0/conditions/1", "yes"],
      ["condition/0/conditions/2", "skipped"],
    ],
  );

  const checked = [
    { path: "condition/0", condition: "state", result: null },
    { path: "condition/1", condition: "state" },
  ];
  const run = changed({ conditions: { result: null, checked } });
  assert.deepEqual(run.conditions, {
    says: "unknown",
    checked: checked.map(({ path }) => ({
      path,
      kind: "state",
      parts: [],
      saw: undefined,
      templateErrors: [],
      says: "unknown",
      why: notTold,
    })),
  });
  assert.deepEqual(changed({ conditions: { skipped: true } }).conditions, {
    says: "skipped",
  });
});

test("what it looked at, and what that really is", () => {
  const { run } = told(read("everything"));
  assert.deepEqual(
    run.lookedAt.find(({ at }) => at === "action/0"),
    {
      at: "action/0",
      about: "state",
      id: "input_number.level",
      state: "20",
      really: "40.0",
      pretended: true,
      ofNow: false,
    },
  );
  assert.deepEqual(run.assumed, {
    read: ["binary_sensor.door", "input_number.level"],
    notRead: [],
    notFound: ["sensor.gone"],
  });

  const late = told(read("at_another_time"));
  const at = Date.parse("2026-12-20T23:00:00-08:00");
  assert.equal(late.at, at);
  assert.deepEqual(late.run.lookedAt, [
    { at: "condition/0", about: "clock", clock: at, really: late.askedAt },
  ]);

  const of = { step: "action/0", entity_id: "sun.sun" };
  assert.deepEqual(
    changed({
      looked_at: [
        { ...of, value: "above_horizon", of_now: true },
        { ...of, attribute: "azimuth", missing: true },
        { ...of, all_attributes: true },
        { ...of, missing: true },
        { ...of, since: "2026-12-20T12:00:00Z" },
        { step: "action/0" },
      ],
    }).lookedAt.map(({ about }) => about),
    ["state", "attribute", "all_attributes", "missing", "since"],
  );
});

test("doors are never left out in silence", () => {
  const { run, entities } = told(read("everything"));
  assert.deepEqual(
    run.doors.map(({ id, door }) => [id, door]),
    [["lock.front", "lock"]],
  );
  assert.deepEqual(
    run.mayReach.map(({ action, id, door }) => [action, id, door]),
    [
      ["lock.lock", undefined, undefined],
      ["cover.open_cover", "cover.garage", "garage"],
    ],
  );
  assert.equal(entities.get("lock.front")?.door, "lock");

  // One this extension has no name for is still one.
  const [portcullis] = changed({
    doors: [
      {
        step: "action/0",
        action: "gate.raise",
        entity_id: "gate.castle",
        door: "portcullis",
        verdict: { is: "raised" },
      },
    ],
  }).doors;
  assert.equal(portcullis.door, undefined);
  assert.deepEqual(portcullis.verdict, { is: "unknown", why: notTold });

  for (const broken of [
    { doors: undefined },
    { may_reach: undefined },
    { doors: [{ step: "action/0", action: "lock.unlock" }] },
  ])
    assert.throws(() => changed(broken), /cannot read/);
});

test("an end it does not know is no end it can tell", () => {
  assert.deepEqual(changed({ end: { how: "exploded", at: "action/1" } }).end, {
    how: "cannot_tell",
    at: "action/1",
    why: notTold,
  });
  assert.equal(changed({ changes: "a_bit" }).changes, "unknown");
  assert.throws(() => changed({ end: undefined }), /cannot read/);

  // Nor does a script this extension cannot read come to a good end.
  const [call] = changed({
    steps: [
      {
        kind: "call_service",
        path: "action/0",
        call: "script.wake_up",
        rounds: ["first"],
        runs: [
          { end: { how: "finished" } },
          { entity_id: "script.wake_up", end: { how: "exploded" } },
        ],
      },
    ],
  }).steps;
  assert(call.kind === "call_service");
  assert.equal(call.rounds, undefined);
  assert.deepEqual(call.scripts, [
    {
      id: "script.wake_up",
      runs: true,
      end: {
        how: "cannot_tell",
        at: undefined,
        why: notTold,
      },
    },
  ]);
});

test("two versions are the same, different, or that is not known", () => {
  const answer = told(read("everything"));
  assert(answer.compared && answer.compared.how !== "not_compared");
  assert.equal(answer.compared.how, "different");
  assert.equal(answer.savedRun?.end.how, "finished");

  const { compared } = told(
    read("everything", {
      compared: {
        same: null,
        differences: [
          { what: "conditions", saved: false, draft: true },
          { what: "only", in: "draft", draft: "action/0" },
          { what: "branch", saved: "action/0", draft: "action/1" },
          {
            what: "step",
            saved: "action/1",
            draft: "action/2",
            different: ["data", "smell"],
          },
          { what: "end" },
          { what: "smell", saved: "action/3", draft: "action/3" },
        ],
        not_known: [
          { what: "step", saved: "a", draft: "b", different: ["data"] },
        ],
        until: { saved: null, draft: "action/4" },
      },
    }),
  );
  assert.deepEqual(compared, {
    how: "unknown",
    identical: false,
    differences: [
      { what: "conditions", saved: false, draft: true },
      { what: "only", in: "draft", path: "action/0" },
      { what: "branch", saved: "action/0", draft: "action/1" },
      {
        what: "step",
        saved: "action/1",
        draft: "action/2",
        different: ["data"],
      },
      { what: "end" },
      { what: "other" },
    ],
    notKnown: [{ saved: "a", draft: "b", different: ["data"] }],
    until: { saved: undefined, draft: "action/4" },
  });

  const problem = { code: "not_managed", facts: {} };
  assert.deepEqual(
    told(read("everything", { compared: { problem } })).compared,
    {
      how: "not_compared",
      why: problem,
    },
  );
});

test("why there is no run, and what is asked first", () => {
  const mistake = read("with_a_mistake");
  assert(mistake.told === "nothing");
  assert.equal(mistake.why.code, "invalid");
  assert.deepEqual(mistake.path, ["actions", 0, "x"]);

  const asks = read("asks_about_a_device");
  assert(asks.told === "asks");
  assert.deepEqual(asks.integrations, [
    {
      domain: "hue",
      name: "Philips Hue",
      steps: ["trigger/0"],
      savedSteps: [],
    },
  ]);
});

test("the triggers, the fields and the saved version", () => {
  const { triggers } = told(read("everything"));
  assert.deepEqual(
    triggers.map(({ path, id, enabled }) => [path, id, enabled]),
    [
      ["trigger/0", "door", true],
      ["trigger/1", "door", false],
    ],
  );

  const { fields } = told(read("a_script"));
  assert.deepEqual(
    fields.map(({ key, required, given }) => [key, required, given]),
    [
      ["level", true, false],
      ["room", false, true],
    ],
  );
  assert.deepEqual(fields[0].default, { known: "all", value: 20, cut: false });
  assert.equal(fields[1].default, undefined);

  const saved = { revision: "abc", same: false, loaded: true };
  assert.deepEqual(read("everything", { saved }).saved, {
    there: true,
    ...saved,
  });
  const problem = { code: "not_saved", facts: {} };
  assert.deepEqual(read("everything", { saved: { problem } }).saved, {
    there: false,
    why: problem,
  });
});

test("an answer about something else, or without its moment, is not read", () => {
  const raw = home.answers.everything;
  assert.throws(() => dryRunAnswer(raw, "script"), /cannot read/);
  for (const broken of [
    { asked_at: "soon" },
    { time_zone: undefined },
    { run: undefined },
    { run: { steps: [] } },
  ])
    assert.throws(() => read("everything", broken), /cannot read/);
});

// Read by the type checker only. What would claim more than is known does not
// compile.
export function wrongUses(value: Value, words: Omit<Worded, "drawn">) {
  // @ts-expect-error A code without words.
  const all: Worded = words;
  // @ts-expect-error A code of nobody.
  const code: Code = "because";
  // @ts-expect-error A value that may not be known.
  const shown = value.value;
  return [all, code, shown];
}

test("the loaded version, and whether the text is that one", () => {
  assert.equal(read("everything").loaded, undefined);
  assert.deepEqual(
    read("everything", { loaded: { revision: "one", same: true } }).loaded,
    { revision: "one", same: true },
  );
  // Only a clear yes is one.
  assert.equal(
    read("everything", { loaded: { revision: "one" } }).loaded?.same,
    false,
  );
  assert.throws(() => read("everything", { loaded: {} }), /cannot read/);
});
