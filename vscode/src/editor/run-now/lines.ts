import { countText, listText, locale, t } from "../../i18n.ts";
import type { CallStep } from "../dry-run/call-words.ts";
import type {
  PossibleDoor,
  ReachedDoor,
  Run,
  ScriptRun,
  Step,
} from "../dry-run/facts.ts";
import { startsScripts } from "../dry-run/script-words.ts";

// The short lines of the question before a real run. Only what matters to
// who is about to say yes: what it does, to what. What has no line of its
// own is counted, or told by its action. It is never left out in silence.

export type NameOf = (id: string) => string;

// The position is there for a call that sets one, when Spook knows which.
type VerbOf = (action: string, position?: number) => Verb;

// How one question words things: the short way, or by the exact action and ID.
type Words = { nameOf: NameOf; verbOf: VerbOf };

// How many names go on one line, before the rest is a number.
const namesPerLine = 3;

type Verb = [sure: (name: string) => string, maybe: (name: string) => string];

const opens: Verb = [
  (name) => t("Opens {0}", name),
  (name) => t("May open {0}", name),
];
const closes: Verb = [
  (name) => t("Closes {0}", name),
  (name) => t("May close {0}", name),
];
const moves: Verb = [
  (name) => t("Opens or closes {0}", name),
  (name) => t("May open or close {0}", name),
];

// From 0, closed, to 100, fully open.
function movesTo(position: number): Verb {
  if (position === 0) return closes;
  if (position === 100) return opens;

  const share = new Intl.NumberFormat(locale, { style: "percent" }).format(
    position / 100,
  );
  return [(name) => t("Sets {0} to {1} open", name, share), moves[1]];
}

// Away and at home are not the same thing for who is inside.
const arms = (withMode: (line: string) => string): Verb => [
  (name) => withMode(t("Arms {0}", name)),
  (name) => withMode(t("May arm {0}", name)),
];
const changes: Verb = [
  (name) => t("Changes {0}", name),
  (name) => t("May change {0}", name),
];

// By the action, without its domain where that makes no difference.
const verbs: Record<string, Verb> = {
  open_cover: opens,
  open_valve: opens,
  "cover.open": opens,
  "lock.open": opens,
  "valve.open": opens,
  close_cover: closes,
  close_valve: closes,
  "cover.close": closes,
  "valve.close": closes,
  "cover.toggle": moves,
  "valve.toggle": moves,
  set_cover_position: moves,
  set_valve_position: moves,
  lock: [(name) => t("Locks {0}", name), (name) => t("May lock {0}", name)],
  unlock: [
    (name) => t("Unlocks {0}", name),
    (name) => t("May unlock {0}", name),
  ],
  alarm_arm_away: arms((line) => t("{0} (away)", line)),
  alarm_arm_custom_bypass: arms((line) => t("{0} (custom bypass)", line)),
  alarm_arm_home: arms((line) => t("{0} (home)", line)),
  alarm_arm_night: arms((line) => t("{0} (night)", line)),
  alarm_arm_vacation: arms((line) => t("{0} (vacation)", line)),
  alarm_disarm: [
    (name) => t("Disarms {0}", name),
    (name) => t("May disarm {0}", name),
  ],
  alarm_trigger: [
    (name) => t("Sets off {0}", name),
    (name) => t("May set off {0}", name),
  ],
  turn_on: [
    (name) => t("Turns on {0}", name),
    (name) => t("May turn on {0}", name),
  ],
  turn_off: [
    (name) => t("Turns off {0}", name),
    (name) => t("May turn off {0}", name),
  ],
  toggle: [
    (name) => t("Turns {0} on or off", name),
    (name) => t("May turn {0} on or off", name),
  ],
  select_option: changes,
  set_value: changes,
  set_temperature: changes,
};

export function oneLine(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export function called(action: string): Verb {
  return [
    (name) => t("Calls {0} for {1}", action, name),
    (name) => t("May call {0} for {1}", action, name),
  ];
}

export function verbOf(action: string, position?: number): Verb {
  if (position !== undefined) return movesTo(position);

  const service = action.slice(action.indexOf(".") + 1);
  if (Object.hasOwn(verbs, action)) return verbs[action];
  if (Object.hasOwn(verbs, service)) return verbs[service];
  return called(action);
}

const setsPosition = new Set([
  "cover.set_cover_position",
  "valve.set_valve_position",
]);

// The way Home Assistant reads it: a whole number, also from a text.
function positionOf(step: Step | undefined) {
  if (step?.kind !== "call_service" || !setsPosition.has(step.action ?? ""))
    return;
  const { data } = step;
  if (!data || data.known === "nothing") return;

  // What Spook does not know of it is null here.
  const { position } = (data.value ?? {}) as { position?: unknown };
  const isNumber =
    typeof position === "number" ||
    (typeof position === "string" && /^\s*\d+\s*$/.test(position));
  const whole = isNumber ? Math.trunc(Number(position)) : -1;
  return whole >= 0 && whole <= 100 ? whole : undefined;
}

// Only an action of its own says what happens to a door. A scene that is
// turned on can lock it as well as unlock it.
function doorVerb(action: string, id: string, words: Words, position?: number) {
  const own = action.split(".")[0] === id.split(".")[0];
  return own ? words.verbOf(action, position) : called(action);
}

function duration(seconds: number) {
  const [amount, unit] =
    seconds < 60
      ? [seconds, "second"]
      : seconds < 3600
        ? [seconds / 60, "minute"]
        : [seconds / 3600, "hour"];
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "long",
    maximumFractionDigits: 1,
  }).format(amount);
}

// How far into the run something is. How long a wait for the home takes is
// not known.
type Moment = { seconds: number; waited: boolean };

export function later({ seconds, waited }: Moment, line: string) {
  if (waited) return t("After waiting: {0}", line);
  return seconds > 0 ? t("After {0}: {1}", duration(seconds), line) : line;
}

// When each step gets its turn, in the order of the steps, and when the walk
// ends. Without the clock every delay counts as one: only the order is left.
type Moments = {
  at: Moment[];
  end: Moment;
  // Where a script stopped that the run does not wait for, by the path of the
  // step.
  stopped: Map<string, Moment>;
};

// When the next step starts, after a step that can hold up the run.
function momentAfter(step: Step, now: Moment, clock: boolean): Moment {
  switch (step.kind) {
    case "delay":
      if (step.seconds === undefined) return { ...now, waited: true };
      return { ...now, seconds: now.seconds + (clock ? step.seconds : 1) };
    case "wait_template":
    case "wait_for_trigger":
      return step.waits === false ? now : { ...now, waited: true };
    default:
      return now;
  }
}

export function moments(steps: Step[], clock = true): Moments {
  // A script that the run does not wait for has a clock of its own, from the
  // moment it starts. Its steps have paths that start with the key of that
  // clock. Every path starts with the one of the run itself.
  const run = "";
  const clocks = new Map<string, Moment>([
    [run, { seconds: 0, waited: false }],
  ]);
  const clockOf = (path: string) =>
    [...clocks]
      .filter(([start]) => path.startsWith(start))
      .reduce((one, other) => (other[0].length > one[0].length ? other : one));

  const ends = new Map<string, string>();
  function startScript(step: CallStep, script: ScriptRun, now: Moment) {
    if (!script.runs) return;
    const start = `${step.path}/${script.id}/`;
    const from = script.waits ? { ...now, waited: true } : now;
    if (step.action !== startsScripts) {
      // Another round can have started this one instead.
      clocks.delete(start);
      clocks.set(clockOf(step.path)[0], from);
      return;
    }

    clocks.set(start, from);
    const { end } = script;
    // In a loop it can stop there in more than one round.
    if (end.how === "cannot_tell" && end.at?.startsWith(start) && !end.rounds)
      ends.set(end.at, start);
  }

  const at = steps.map((step) => {
    const [key, now] = clockOf(step.path);
    if (step.disabled) return now;
    clocks.set(key, momentAfter(step, now, clock));
    if (step.kind === "call_service")
      for (const script of step.scripts ?? []) startScript(step, script, now);
    return now;
  });

  const stopped = new Map<string, Moment>();
  for (const [path, start] of ends) {
    const moment = clocks.get(start);
    if (moment) stopped.set(path, moment);
  }
  return { at, end: clockOf(run)[1], stopped };
}

// How long each of the waits takes, wherever it is.
export const delaysOf = (steps: Step[]) =>
  steps.flatMap((step) =>
    step.kind === "delay" && !step.disabled ? [step.seconds ?? 0] : [],
  );

const sameMoment = (one: Moment, other: Moment) =>
  one.seconds === other.seconds && one.waited === other.waited;

const atOnce = (times: Moment[]) =>
  times.every((moment) => sameMoment(moment, times[0]));

// One line for what every round of a loop does again.
function often(line: string, times: Moment[]) {
  if (times.length < 2) return later(times[0], line);
  return later(
    times[0],
    atOnce(times)
      ? t("{0}, {1} times", line, times.length)
      : t("{0}, the first of {1} times", line, times.length),
  );
}

const noMoment = (line: string) => t("{0} (Spook cannot tell when)", line);

function through(line: string, group: string | undefined, nameOf: NameOf) {
  return group ? t("{0}, through {1}", line, nameOf(group)) : line;
}

function doorLine(door: ReachedDoor, words: Words, step?: Step) {
  const { nameOf } = words;
  const [sure] = doorVerb(door.action, door.id, words, positionOf(step));
  const line = through(sure(nameOf(door.id)), door.through, nameOf);
  return door.verdict.is === "already"
    ? t("{0} (it is like that already)", line)
    : line;
}

// Whether there were more steps or entities than Spook sends.
export function isCut({ limits }: Run) {
  return limits.some(
    (limit) => limit === "steps_cut" || limit === "entities_cut",
  );
}

// All of them, each with its moment, or that Spook does not know when. The same
// step does the same to one in every round, or not: that is a line of its own.
export function doorLines(run: Run, { at }: Moments, words: Words) {
  const { doors, steps } = run;
  const found = new Map<string, { line: string; steps: Set<number> }>();
  // What was too much to send is missing in the count.
  const cut = isCut(run);
  for (const door of doors) {
    const first = steps.findIndex(
      ({ path, rounds }) =>
        path === door.at && rounds?.join() === door.rounds?.join(),
    );
    const reached = first === -1 ? undefined : reaches(steps[first], door);

    // Also in every other round that does the same, but maybe not as far.
    const taken = new Set([first]);
    if (!cut && reached)
      steps.forEach((step, index) => {
        if (step.path === door.at && reaches(step, door) === reached)
          taken.add(index);
      });

    // A round that was too much to send can go to another position.
    const isAll = !cut || !door.rounds;
    for (const index of taken) {
      const line = doorLine(door, words, isAll ? steps[index] : undefined);
      const key = JSON.stringify([door.at, line]);
      const lines = found.get(key) ?? { line, steps: new Set() };
      found.set(key, lines);
      if (index !== -1) lines.steps.add(index);
    }
  }
  return [...found.values()].map(({ line, steps: taken }) => {
    const times = [...taken].sort((one, other) => one - other);
    return times.length
      ? often(
          line,
          times.map((index) => at[index]),
        )
      : noMoment(line);
  });
}

// What a step does to a door, or to the group it is in.
const reaches = (step: Step, { id, through, action }: ReachedDoor) =>
  step.kind === "call_service" && step.action === action
    ? step.entities.find((entity) => entity.id === (through ?? id))?.is
    : undefined;

// What these start takes its own time.
const startsAnother = /^(?:automation|python_script|script)\./;
const ofDoors = /^(?:alarm_control_panel|cover|lock|valve)\./;

// When one that may be reached is, as far as that is known. Another round of a
// loop can come later, and so can everything after the place where Spook stops.
function whenMaybe(
  { at: path, action, id }: PossibleDoor,
  { steps, end }: Run,
  moments: Moments,
): Moment | undefined {
  if (!action || startsAnother.test(action)) return;
  if (!id && !ofDoors.test(action)) return;
  if (end.how === "cannot_tell" && end.at === path) return moments.end;
  const stopped = moments.stopped.get(path);
  if (stopped) return stopped;

  const index = steps.findIndex((step) => step.path === path);
  return steps[index]?.rounds ? undefined : moments.at[index];
}

export function maybeLine(
  door: PossibleDoor,
  run: Run,
  moments: Moments,
  words: Words,
) {
  const { action, id } = door;
  const when = whenMaybe(door, run, moments);
  if (id) {
    const line = maybeText(door, id, words);
    return when ? later(when, line) : noMoment(line);
  }

  if (!action)
    return t(
      "May open, unlock, arm or disarm anything. Spook cannot tell what, or when.",
    );
  return when
    ? later(
        when,
        t(
          "May call {0} for any door, valve, lock or alarm. Spook cannot tell which.",
          action,
        ),
      )
    : t(
        "May call {0} for any door, valve, lock or alarm. Spook cannot tell which, or when.",
        action,
      );
}

function maybeText(door: PossibleDoor, id: string, words: Words) {
  const { nameOf } = words;
  const name = nameOf(id);
  const line = door.action
    ? doorVerb(door.action, id, words)[1](name)
    : t("May do something with {0}", name);
  return through(line, door.through, nameOf);
}

const notReached = new Set(["missing", "refuses", "skipped_unavailable"]);

function notifies({ action = "", disabled }: CallStep) {
  return (
    !disabled &&
    (action.startsWith("notify.") ||
      action === "persistent_notification.create")
  );
}

// What a call does to what it reaches, the doors aside: those have a line of
// their own.
function callLine(
  step: CallStep,
  doors: Set<string>,
  { nameOf, verbOf }: Words,
) {
  const { action = "", entities } = step;
  const acts = entities.filter(
    ({ id, is }) =>
      !notReached.has(is) &&
      is !== "already" &&
      is !== "passed_by" &&
      !doors.has(id),
  );
  if (acts.length) {
    const names = acts.slice(0, namesPerLine).map(({ id }) => nameOf(id));
    const rest = acts.length - names.length;
    if (rest) names.push(countText(rest, "{0} more", "{0} more"));
    return verbOf(action, positionOf(step))[0](listText(names));
  }
  // It does something, and not to an entity.
  if (!entities.length && step.verdict?.is !== "already")
    return t("Calls {0}", action);
}

// Everything but the doors, in the order of the run.
export function restLines(
  { steps, doors }: Run,
  { at }: Moments,
  words: Words,
) {
  const { nameOf } = words;
  // What a step does again in another round is one line, with how often.
  const lines = new Map<string, { line: string; times: Moment[] }>();
  const already = new Set<string>();
  const unreached = new Set<string>();
  const wrong = new Set<string>();
  const noWords = new Set<string>();

  function tell({ path }: Step, when: Moment, line: string) {
    const key = JSON.stringify([path, line]);
    const told = lines.get(key) ?? { line, times: [] };
    lines.set(key, told);
    told.times.push(when);
  }

  // A run can send a lot of them. Together they are one line, by moment.
  const sent = new Map<string, Moment[]>();
  const together = new Map<string, number>();
  steps.forEach((step, index) => {
    if (step.kind === "call_service" && notifies(step))
      sent.set(step.path, [...(sent.get(step.path) ?? []), at[index]]);
  });
  for (const times of sent.values())
    if (atOnce(times)) {
      const key = JSON.stringify(times[0]);
      together.set(key, (together.get(key) ?? 0) + times.length);
    }
  const sends = (count: number) =>
    countText(count, "Sends {0} notification", "Sends {0} notifications");

  function scriptLine({ path, action }: CallStep, script: ScriptRun) {
    const name = nameOf(script.id);
    if (!script.runs) return t("Does not start the script {0}", name);
    const { end } = script;
    if (end.how === "cannot_tell" && end.at === path)
      return t(
        "Calls the script {0} (Spook cannot tell what comes of that)",
        name,
      );
    return action === startsScripts
      ? t("Starts the script {0}", name)
      : t("Runs the script {0}", name);
  }

  function tellCall(step: CallStep, when: Moment) {
    if (notifies(step)) {
      if (!atOnce(sent.get(step.path) ?? [])) return tell(step, when, sends(1));
      const key = JSON.stringify(when);
      const count = together.get(key);
      together.delete(key);
      if (count) tell(step, when, sends(count));
      return;
    }

    for (const script of step.scripts ?? [])
      tell(step, when, scriptLine(step, script));
    const scripts = new Set(step.scripts?.map(({ id }) => id));
    const entities = step.entities.filter(({ id }) => !scripts.has(id));
    if (scripts.size && !entities.length) return;
    const told = new Set(
      doors.filter((door) => door.at === step.path).map(({ id }) => id),
    );
    for (const { id, is } of entities) {
      if (is === "already" && !told.has(id)) already.add(id);
      if (notReached.has(is)) unreached.add(id);
    }
    const line = callLine({ ...step, entities }, told, words);
    if (line) tell(step, when, line);
  }

  steps.forEach((step, index) => {
    if (step.disabled) return;
    if (step.passedOver) wrong.add(step.path);

    if (step.kind === "call_service") {
      if (step.action) tellCall(step, at[index]);
      else noWords.add(step.path);
    } else if (step.kind === "event")
      tell(
        step,
        at[index],
        // Its name can be a secret of the YAML, and then it is not told.
        step.event ? t("Fires the event {0}", step.event) : t("Fires an event"),
      );
    else if (step.kind === "other") {
      // What is in a sequence has steps of its own here.
      if (step.name !== "sequence" && step.name !== "parallel")
        noWords.add(step.path);
    }
  });

  // Told after the rest, and never cut off: there are only a few of them.
  const counted = [
    noWords.size &&
      countText(
        noWords.size,
        "Takes {0} step Spook has no words for",
        "Takes {0} steps Spook has no words for",
      ),
    already.size &&
      countText(
        already.size,
        "{0} entity is like that already",
        "{0} entities are like that already",
      ),
    unreached.size &&
      countText(
        unreached.size,
        "{0} entity is not reached: it is missing, unavailable or does not take this",
        "{0} entities are not reached: they are missing, unavailable or do not take this",
      ),
    wrong.size &&
      countText(
        wrong.size,
        "Goes on after {0} step that goes wrong",
        "Goes on after {0} steps that go wrong",
      ),
  ].filter((line) => typeof line === "string");
  const told = [...lines.values()].map(({ line, times }) => often(line, times));
  return { lines: [...new Set(told)], counted };
}
