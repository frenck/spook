import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { dryRunAnswer } from "../../../src/editor/dry-run/read-answer.ts";
import type { RunAnswer } from "../../../src/editor/dry-run/story.ts";
import { question } from "../../../src/editor/run-now/question.ts";

type Raw = Record<string, unknown>;

const call = (
  path: string,
  action: string,
  ids: string[],
  is = "every_run",
) => ({
  kind: "call_service",
  path,
  call: action,
  entities: ids.map((entity_id) => ({ entity_id, is })),
});
const door = (step: string, action: string, entity_id: string, more = {}) => ({
  step,
  action,
  entity_id,
  door: "lock",
  verdict: { is: "every_run" },
  ...more,
});
const maybe = (step: string, more: Raw) => ({
  step,
  why: { code: "too_slow", facts: {} },
  ...more,
});

function told(
  run: Raw,
  names: Record<string, string> = {},
  kind = "automation",
) {
  const answer = dryRunAnswer(
    {
      kind,
      asked_at: "2026-12-20T12:00:00-08:00",
      time_zone: "US/Pacific",
      entities: Object.fromEntries(
        Object.entries(names).map(([id, name]) => [id, { name, state: "on" }]),
      ),
      run: {
        steps: [],
        doors: [],
        may_reach: [],
        end: { how: "finished" },
        changes: "something",
        ...run,
      },
    },
    kind as "automation",
  );
  assert.equal(answer.told, "run");
  return answer;
}

const ask = (
  answer: RunAnswer | undefined,
  more: Partial<Parameters<typeof question>[0]> = {},
) => question({ kind: "automation", answer, ...more });

test("says what it does in short lines, what opens or unlocks first", () => {
  const names = {
    "light.hall": "Hallway light",
    "cover.garage": "Garage door",
    "lock.front": "Front door",
    "alarm_control_panel.home": "Alarm",
  };
  const answer = told(
    {
      steps: [
        call("action/0", "light.turn_on", ["light.hall"]),
        call("action/1", "notify.phone", []),
        call("action/2", "cover.open_cover", ["cover.garage"]),
        call("action/3", "lock.unlock", ["lock.front"]),
        call("action/4", "alarm_control_panel.alarm_disarm", [
          "alarm_control_panel.home",
        ]),
      ],
      doors: [
        door("action/2", "cover.open_cover", "cover.garage"),
        door("action/3", "lock.unlock", "lock.front"),
        door(
          "action/4",
          "alarm_control_panel.alarm_disarm",
          "alarm_control_panel.home",
        ),
      ],
    },
    names,
  );

  assert.equal(
    ask(answer),
    [
      "Opens Garage door",
      "Unlocks Front door",
      "Disarms Alarm",
      "",
      "Turns on Hallway light",
      "Sends 1 notification",
    ].join("\n"),
  );
});

test("never cuts off a door, however many there are", () => {
  const locks = Array.from({ length: 20 }, (_, index) => `lock.door_${index}`);
  const lights = Array.from(
    { length: 12 },
    (_, index) => `light.lamp_${index}`,
  );
  const answer = told({
    steps: [
      ...lights.map((id, index) =>
        call(`action/${index}`, "light.turn_on", [id]),
      ),
      call("action/12", "lock.unlock", locks),
    ],
    doors: locks.map((id) => door("action/12", "lock.unlock", id)),
  });

  const lines = ask(answer).split("\n");
  assert.equal(lines.filter((line) => line.startsWith("Unlocks ")).length, 20);
  assert.equal(lines.filter((line) => line.startsWith("Turns on ")).length, 8);
  assert.equal(lines.at(-1), "… 4 more");
});

test("names a lock behind a group, and one it may reach", () => {
  const answer = told(
    {
      steps: [call("action/0", "lock.unlock", ["group.locks"])],
      doors: [
        door("action/0", "lock.unlock", "lock.front", {
          through: "group.locks",
        }),
      ],
      may_reach: [
        maybe("action/1", { action: "lock.lock", entity_id: "lock.back" }),
        maybe("action/2", {
          action: "scene.turn_on",
          entity_id: "lock.shed",
          through: "group.locks",
        }),
      ],
      end: { how: "cannot_tell", at: "action/1", why: {} },
    },
    {
      "lock.front": "Front door",
      "lock.back": "Back door",
      "lock.shed": "Shed",
      "group.locks": "All locks",
    },
  );

  assert.equal(
    ask(answer),
    [
      "Unlocks Front door, through All locks",
      "May lock Back door",
      // A scene does not say whether it locks or unlocks. It is after the step
      // where Spook stops, so nobody knows when.
      "May call scene.turn_on for Shed, through All locks (Spook cannot tell when)",
      "",
      "Unlocks All locks",
      "",
      "Spook cannot tell what happens next.",
    ].join("\n"),
  );
});

test("says how an alarm is armed", () => {
  const house = "alarm_control_panel.house";
  const arms = (mode: string) => "alarm_control_panel.alarm_arm_" + mode;
  const modes = ["away", "home", "night", "vacation", "custom_bypass"];
  const answer = told(
    {
      steps: modes.map((mode, index) =>
        call("action/" + index, arms(mode), [house]),
      ),
      doors: modes.map((mode, index) =>
        door("action/" + index, arms(mode), house, { door: "alarm" }),
      ),
      may_reach: [
        maybe("action/5", { action: arms("away"), entity_id: house }),
      ],
    },
    { [house]: "House alarm" },
  );

  assert.deepEqual(ask(answer).split("\n"), [
    "Arms House alarm (away)",
    "Arms House alarm (home)",
    "Arms House alarm (night)",
    "Arms House alarm (vacation)",
    "Arms House alarm (custom bypass)",
    "May arm House alarm (away) (Spook cannot tell when)",
  ]);
});

test("says how far a call opens something, when Spook knows", () => {
  const garage = "cover.garage";
  const set = "cover.set_cover_position";
  const line = (position: unknown, more: Raw = {}) =>
    ask(
      told(
        {
          steps: [
            {
              ...call("action/0", set, [garage]),
              data: { value: { position } },
            },
          ],
          doors: [door("action/0", set, garage, { door: "garage" })],
          ...more,
        },
        { [garage]: "Garage door" },
      ),
    );
  assert.equal(line(30), "Sets Garage door to 30% open");
  assert.equal(line("30"), "Sets Garage door to 30% open");
  assert.equal(line(0), "Closes Garage door");
  assert.equal(line(100), "Opens Garage door");
  for (const unknown of [null, "{{ level }}", "", 130, true])
    assert.equal(line(unknown), "Opens or closes Garage door");
  // One that only shades is in the rest of the list.
  assert.equal(line(30, { doors: [] }), "Sets Garage door to 30% open");
  assert.equal(
    line(30, {
      doors: [],
      may_reach: [maybe("action/0", { action: set, entity_id: garage })],
    }).split("\n")[0],
    "May open or close Garage door",
  );
});

test("a round that opens something further has its own line", () => {
  const garage = "cover.garage";
  const set = "cover.set_cover_position";
  const rounds = (more: Raw = {}) =>
    ask(
      told(
        {
          steps: [20, 60, 60].map((position, index) => ({
            ...call("action/0/repeat/sequence/0", set, [garage]),
            rounds: [index + 1],
            data: { value: { position } },
          })),
          doors: [
            door("action/0/repeat/sequence/0", set, garage, { rounds: [1] }),
          ],
          ...more,
        },
        { [garage]: "Garage door" },
      ),
    );
  assert.equal(
    rounds(),
    "Sets Garage door to 20% open\nSets Garage door to 60% open, 2 times",
  );
  assert.match(
    rounds({ limits: ["steps_cut"] }),
    /^Opens or closes Garage door$/m,
  );
});

test("says that it can be any lock when a template decides which", () => {
  const cannotTell = { how: "cannot_tell", at: "action/0", why: {} };
  const one = told({
    may_reach: [maybe("action/0", { action: "lock.unlock", any: true })],
    end: cannotTell,
    changes: "unknown",
  });
  assert.match(
    ask(one),
    /^May call lock\.unlock for any door, valve, lock or alarm\. Spook cannot tell which\.\n\nSpook cannot tell what this does\. It can be anything in this automation/,
  );

  const all = told({
    may_reach: [maybe("action/0", { any: true })],
    end: cannotTell,
    changes: "unknown",
  });
  assert.match(ask(all), /^May open, unlock, arm or disarm anything\./);
});

test("says when something happens later, and where Spook cannot tell", () => {
  const answer = told({
    steps: [
      call("action/0", "light.turn_on", ["light.hall"]),
      { kind: "delay", path: "action/1", delay: 120, waits: true },
      call("action/2", "notify.phone", []),
      call("action/3", "notify.tablet", []),
      call("action/4", "lock.lock", ["lock.front"]),
    ],
    doors: [door("action/4", "lock.lock", "lock.front")],
    end: { how: "cannot_tell", at: "action/5", why: {} },
  });
  assert.equal(
    ask(answer),
    [
      "After 2 minutes: Locks lock.front",
      "",
      "Turns on light.hall",
      "After 2 minutes: Sends 2 notifications",
      "",
      "After 2 minutes: Spook cannot tell what happens next.",
    ].join("\n"),
  );

  const waits = told({
    steps: [
      { kind: "wait_template", path: "action/0", waits: null },
      { kind: "delay", path: "action/1", delay: 60, waits: true },
      call("action/2", "light.turn_off", ["light.hall"]),
    ],
  });
  assert.equal(ask(waits), "After waiting: Turns off light.hall");

  // One that is true already takes no time.
  const ready = told({
    steps: [
      { kind: "wait_template", path: "action/0", waits: false },
      call("action/1", "light.turn_off", ["light.hall"]),
    ],
  });
  assert.equal(ask(ready), "Turns off light.hall");
});

const wait = (path: string, seconds: number, rounds?: number[]) => ({
  kind: "delay",
  path,
  delay: seconds,
  waits: true,
  ...(rounds ? { rounds } : {}),
});
const loop = (path: string, times: number) => ({
  kind: "repeat",
  path,
  repeat: "count",
  times,
  walked: times,
});
const numbers = (count: number) =>
  Array.from({ length: count }, (_, index) => index + 1);

test("a lock in a later round of a loop has the moment of that round", () => {
  const inLoop = "action/0/repeat/sequence";
  const lamp = (round: number) => ({
    ...call(`${inLoop}/0`, "light.turn_on", ["light.hall"]),
    rounds: [round],
  });
  const answer = told({
    steps: [
      loop("action/0", 2),
      lamp(1),
      wait(`${inLoop}/1`, 60, [1]),
      lamp(2),
      wait(`${inLoop}/1`, 60, [2]),
      {
        ...call(`${inLoop}/2/then/0`, "lock.unlock", ["lock.front"]),
        rounds: [2],
      },
    ],
    doors: [
      door(`${inLoop}/2/then/0`, "lock.unlock", "lock.front", { rounds: [2] }),
    ],
  });
  assert.equal(
    ask(answer),
    [
      "After 2 minutes: Unlocks lock.front",
      "",
      "Turns on light.hall, the first of 2 times",
    ].join("\n"),
  );
});

test("ten rounds that do the same are not ten lines", () => {
  const path = "action/0/repeat/sequence/0";
  const rounds = (pause: boolean) =>
    told({
      steps: [
        loop("action/0", 10),
        ...numbers(10).flatMap((round) => [
          { ...call(path, "lock.unlock", ["lock.front"]), rounds: [round] },
          {
            ...call("action/0/repeat/sequence/1", "notify.phone", []),
            rounds: [round],
          },
          ...(pause ? [wait("action/0/repeat/sequence/2", 60, [round])] : []),
        ]),
      ],
      doors: [door(path, "lock.unlock", "lock.front", { rounds: [1] })],
    });
  assert.equal(
    ask(rounds(false)),
    "Unlocks lock.front, 10 times\n\nSends 10 notifications",
  );
  assert.equal(
    ask(rounds(true)),
    [
      "Unlocks lock.front, the first of 10 times",
      "",
      "Sends 1 notification, the first of 10 times",
    ].join("\n"),
  );
});

test("a round that does something else to a lock has its own line", () => {
  const path = "action/0/repeat/sequence/0";
  const answer = told({
    steps: [
      loop("action/0", 2),
      { ...call(path, "lock.unlock", ["lock.front"]), rounds: [1] },
      wait("action/0/repeat/sequence/1", 60, [1]),
      { ...call(path, "lock.lock", ["lock.front"]), rounds: [2] },
    ],
    doors: [
      door(path, "lock.unlock", "lock.front", { rounds: [1] }),
      door(path, "lock.lock", "lock.front", { rounds: [2] }),
    ],
  });
  assert.equal(
    ask(answer),
    "Unlocks lock.front\nAfter 1 minute: Locks lock.front",
  );
});

test("a lock behind a group counts the rounds of that group", () => {
  const path = "action/0/repeat/sequence/0";
  const answer = told({
    steps: [
      loop("action/0", 3),
      ...numbers(3).map((round) => ({
        ...call(path, "lock.lock", ["group.locks"]),
        rounds: [round],
      })),
    ],
    doors: [
      door(path, "lock.lock", "lock.front", {
        rounds: [1],
        through: "group.locks",
        verdict: { is: "already" },
      }),
    ],
  });
  assert.match(
    ask(answer),
    /^Locks lock\.front, through group\.locks \(it is like that already\), 3 times\n/,
  );
});

const starts = (
  path: string,
  action: string,
  script: string,
  more: Raw = {},
) => ({
  ...call(path, action, [script]),
  runs: [{ entity_id: script, end: { how: "finished" }, ...more }],
});

test("what a script waits for only holds up who waits for that script", () => {
  const inside = "action/0/script.night/sequence";
  const run = (action: string) =>
    told(
      {
        steps: [
          starts("action/0", action, "script.night"),
          wait(`${inside}/0`, 300),
          call(`${inside}/1`, "lock.unlock", ["lock.front"]),
          call("action/1", "cover.open_cover", ["cover.garage"]),
          call("action/2", "light.turn_on", ["light.hall"]),
        ],
        doors: [
          door(`${inside}/1`, "lock.unlock", "lock.front"),
          door("action/1", "cover.open_cover", "cover.garage"),
        ],
      },
      { "script.night": "Good night" },
    );

  assert.equal(
    ask(run("script.turn_on")),
    [
      "After 5 minutes: Unlocks lock.front",
      "Opens cover.garage",
      "",
      "Starts the script Good night",
      "Turns on light.hall",
    ].join("\n"),
  );
  assert.equal(
    ask(run("script.night")),
    [
      "After 5 minutes: Unlocks lock.front",
      "After 5 minutes: Opens cover.garage",
      "",
      "Runs the script Good night",
      "After 5 minutes: Turns on light.hall",
    ].join("\n"),
  );
});

test("a script that has to wait its turn does nothing at once", () => {
  const path = "action/0/script.night/sequence/0";
  const answer = told({
    steps: [
      starts("action/0", "script.turn_on", "script.night", { waits: true }),
      call(path, "lock.unlock", ["lock.front"]),
      call("action/1", "light.turn_on", ["light.hall"]),
    ],
    doors: [door(path, "lock.unlock", "lock.front")],
  });
  assert.equal(
    ask(answer),
    [
      "After waiting: Unlocks lock.front",
      "",
      "Starts the script script.night",
      "Turns on light.hall",
    ].join("\n"),
  );
});

test("a lock in a script Spook could not go into is told, without a moment", () => {
  const answer = told({
    steps: [
      starts("action/0", "script.turn_on", "script.night", {
        end: { how: "cannot_tell", at: "action/0", why: {} },
      }),
      wait("action/1", 60),
      call("action/2", "light.turn_on", ["light.hall"]),
    ],
    may_reach: [
      maybe("action/0", { action: "script.turn_on", any: true }),
      maybe("action/0", { action: "script.turn_on", entity_id: "lock.front" }),
    ],
  });
  assert.equal(
    ask(answer),
    [
      "May call script.turn_on for any door, valve, lock or alarm. Spook cannot tell which, or when.",
      "May call script.turn_on for lock.front (Spook cannot tell when)",
      "",
      "Calls the script script.night (Spook cannot tell what comes of that)",
      "After 1 minute: Turns on light.hall",
    ].join("\n"),
  );
});

test("a script that runs already is not one that is like that already", () => {
  const answer = told({
    steps: [
      {
        ...call("action/0", "script.turn_on", ["script.night"], "already"),
        runs: [
          {
            entity_id: "script.night",
            not_started: { code: "script_runs_already", facts: {} },
          },
        ],
      },
    ],
  });
  assert.equal(ask(answer), "Does not start the script script.night");
});

test("a script nobody waits for that stops has the moment it stops at", () => {
  const inside = "action/0/script.night/sequence";
  const stops = { how: "cannot_tell", at: `${inside}/1`, why: {} };
  const answer = told({
    steps: [
      starts("action/0", "script.turn_on", "script.night", { end: stops }),
      wait(`${inside}/0`, 120),
      wait("action/1", 3600),
      call("action/2", "light.turn_on", ["light.hall"]),
    ],
    may_reach: [
      maybe(`${inside}/1`, { action: "lock.unlock", entity_id: "lock.front" }),
      maybe(`${inside}/2`, { action: "lock.unlock", entity_id: "lock.back" }),
    ],
  });
  assert.match(
    ask(answer),
    /^After 2 minutes: May unlock lock\.front\nMay unlock lock\.back \(Spook cannot tell when\)\n/,
  );
});

test("a lock whose step was too much to send says that nobody knows when", () => {
  const answer = told({
    steps: [wait("action/0", 60)],
    doors: [door("action/900", "lock.unlock", "lock.front")],
    limits: ["steps_cut"],
  });
  assert.match(
    ask(answer),
    /^Unlocks lock\.front \(Spook cannot tell when\)\n/,
  );
});

test("counts or names what has no line of its own", () => {
  const answer = told({
    steps: [
      { kind: "call_service", path: "action/0", call: "shell_command.boo" },
      call("action/1", "climate.set_fan_mode", ["climate.living"]),
      { kind: "event", path: "action/2", event: "boo", verdict: {} },
      call("action/3", "light.turn_on", ["light.a", "light.b"], "already"),
      call("action/4", "light.turn_on", ["light.gone"], "missing"),
      call("action/5", "light.turn_on", [
        "light.a",
        "light.b",
        "light.c",
        "light.d",
        "light.e",
      ]),
      { kind: "device", path: "action/6" },
      { kind: "sequence", path: "action/8" },
      { kind: "call_service", path: "action/9", skipped: "disabled" },
      {
        kind: "call_service",
        path: "action/10",
        call: "test.fails",
        continues: true,
        error: {},
      },
    ],
    limits: ["entities_cut"],
    unsure: [{ code: "too_slow", facts: {} }],
  });
  assert.equal(
    ask(answer),
    [
      "Calls shell_command.boo",
      "Calls climate.set_fan_mode for climate.living",
      "Fires the event boo",
      "Turns on light.a, light.b, light.c, and 2 more",
      "Calls test.fails",
      "Takes 1 step Spook has no words for",
      "2 entities are like that already",
      "1 entity is not reached: it is missing, unavailable or does not take this",
      "Goes on after 1 step that goes wrong",
      "",
      "It does more than Spook can show here.",
      "Spook is not sure of all of this. It can turn out otherwise.",
    ].join("\n"),
  );
});

test("says that it changes nothing, and where it stops", () => {
  const already = told(
    {
      steps: [call("sequence/0", "light.turn_on", ["light.hall"], "already")],
      changes: "nothing",
    },
    {},
    "script",
  );
  assert.equal(
    question({ kind: "script", answer: already }),
    "1 entity is like that already\n\nThis script changes nothing right now. You can still run it.",
  );
  assert.match(
    ask(
      told({
        end: { how: "condition_failed", at: "action/0" },
        changes: "nothing",
      }),
    ),
    /^It stops early: .*\nThis automation changes nothing right now/,
  );
  assert.match(
    ask(
      told({
        end: { how: "error", at: "action/0", error: {} },
        changes: "nothing",
      }),
    ),
    /^Something goes wrong in it right now, and it stops there\./,
  );
});

test("says that it can be anything when Spook knows nothing", () => {
  const anything =
    /^Spook cannot tell what this does\. It can be anything in this automation, also opening, unlocking, arming or disarming\.$/;
  assert.match(ask(undefined), anything);
  assert.match(
    ask(
      told({
        end: { how: "cannot_tell", at: "action/0", why: {} },
        changes: "unknown",
      }),
    ),
    anything,
  );
  // Nothing to tell, and no word that nothing changes either.
  assert.match(ask(told({ changes: "unknown" })), anything);
});

test("starts with what is different about this run", () => {
  const answer = told({
    steps: [call("action/0", "light.turn_on", ["light.hall"])],
    notes: [
      { code: "is_off", facts: {} },
      { code: "runs_already", facts: {} },
    ],
  });
  assert.equal(
    ask(answer, { runs: "without_edits", conditions: "no" }),
    [
      "Runs the saved version, without your changes.",
      "Its conditions say no right now. Running it here skips them.",
      "It is still running, and does one run at a time. This run would be dropped.",
      "",
      "Turns on light.hall",
    ].join("\n"),
  );
  assert.match(
    ask(answer, { conditions: "unknown" }),
    /^Spook cannot tell what its conditions say right now\./,
  );
  assert.doesNotMatch(ask(answer, { conditions: "yes" }), /conditions/);
});

test("tells two things with the same name apart, and keeps a name on its line", () => {
  const answer = told(
    {
      steps: [call("action/0", "lock.unlock", ["lock.a", "lock.b", "lock.c"])],
      doors: ["lock.a", "lock.b", "lock.c"].map((id) =>
        door("action/0", "lock.unlock", id),
      ),
    },
    {
      "lock.a": "Door",
      "lock.b": "Door",
      "lock.c": "Shed\n\nTurns on nothing",
    },
  );
  assert.deepEqual(ask(answer).split("\n"), [
    "Unlocks Door (lock.a)",
    "Unlocks Door (lock.b)",
    "Unlocks Shed Turns on nothing",
  ]);
});

test("reads the real answers of a home, and leaves no door out", async () => {
  const { answers } = JSON.parse(
    await readFile(
      new URL("../dry-run/home-answers.json", import.meta.url),
      "utf8",
    ),
  ) as { answers: Record<string, Raw> };
  const answer = dryRunAnswer(answers.everything, "automation") as RunAnswer;
  const text = ask(answer);

  const doors = [...answer.run.doors, ...answer.run.mayReach];
  assert.ok(doors.length > 1);
  for (const { id } of doors)
    if (id) assert.ok(text.includes(answer.entities.get(id)?.name ?? id), id);
  assert.match(text, /^After waiting|^Unlocks/);
  assert.match(text, /Spook cannot tell what happens next\./);
});

test("can say the same without how long the delays take", () => {
  const after = (delay: number) =>
    told({
      steps: [
        { kind: "delay", path: "action/0", delay, waits: true },
        call("action/1", "light.turn_on", ["light.hall"]),
      ],
    });
  const without = (delay: number) =>
    question({
      kind: "automation",
      answer: after(delay),
      clock: false,
    });

  assert.notEqual(ask(after(20)), ask(after(19)));
  assert.equal(without(20), without(19));
});

test("says that what is loaded can be older than the file", () => {
  assert.equal(
    ask(undefined, { runs: "loaded" }).split("\n")[0],
    "Runs what Home Assistant has loaded. Changes in the file since the last reload are not in it.",
  );
});

test("a step whose name is not told is still told", () => {
  assert.equal(
    ask(
      told({
        steps: [
          { kind: "event", path: "action/0" },
          { kind: "call_service", path: "action/1" },
          { kind: "call_service", path: "action/2", skipped: "disabled" },
        ],
      }),
    ),
    "Fires an event\nTakes 1 step Spook has no words for",
  );
});
