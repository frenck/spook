import { t } from "../../i18n.ts";
import type { DryRunAnswer, Kind, Run } from "../dry-run/facts.ts";
import { firstOf } from "../first-of.ts";
import {
  called,
  doorLines,
  later,
  maybeLine,
  moments,
  restLines,
  verbOf,
  type NameOf,
} from "./lines.ts";

// What a home that was asked says, where there is something to ask about.
export type Told = Extract<DryRunAnswer, { told: "run" }>;

// What the conditions at the top say now. Run skips them.
export type Conditions = "yes" | "no" | "unknown";

const most = 8;

// The names in one question. Two things with the same name get their ID too:
// only one of them is the garage door somebody thinks of.
function naming({ entities }: Told, exact: boolean): NameOf {
  // A name is of the home. It gets one line, whatever is in it.
  const plain = (id: string) =>
    entities.get(id)?.name.replace(/\s+/g, " ").trim() || id;
  const seen = new Map<string, number>();
  for (const id of entities.keys())
    seen.set(plain(id), (seen.get(plain(id)) ?? 0) + 1);

  return (id) => {
    const name = plain(id);
    if (name === id) return id;
    return exact || (seen.get(name) ?? 0) > 1 ? `${name} (${id})` : name;
  };
}

// What a run does to what, by action and ID, also where the question is
// shorter. Two locks can have the same name, and arming reads the same for home
// and away. Not in it: a value that a call sets, like a brightness. That can
// follow a sensor, and then there would be no end to asking. Except for a door:
// how far it opens is what somebody said yes to.
export function effects({ run }: Told): string {
  const steps = run.steps.flatMap((step): unknown[] => {
    if (step.disabled) return [];
    const { path, rounds } = step;
    if (step.kind === "event") return [[path, rounds, step.event]];
    if (step.kind !== "call_service") return [];
    return [
      [
        path,
        rounds,
        step.action,
        step.entities.map(({ id, is }) => [id, is].join(" ")).sort(),
        step.scripts?.map(({ id, runs }) => [id, runs]),
      ],
    ];
  });
  const doors = run.doors.map(
    ({ at, rounds, action, id, through, verdict }) => [
      at,
      rounds,
      action,
      id,
      through,
      verdict.is,
      verdict.is === "changes" &&
        verdict.changes.map(({ what, to }) => [what, to]),
    ],
  );
  const maybe = run.mayReach.map(({ at, action, id, through }) => [
    at,
    action,
    id,
    through,
  ]);
  return JSON.stringify([steps, doors, maybe]);
}

function anything(kind: Kind) {
  return kind === "automation"
    ? t(
        "Spook cannot tell what this does. It can be anything in this automation, also opening, unlocking, arming or disarming.",
      )
    : t(
        "Spook cannot tell what this does. It can be anything in this script, also opening, unlocking, arming or disarming.",
      );
}

function ending({ end, changes, unsure, limits }: Run, kind: Kind) {
  const lines: string[] = [];
  // The parts that were too many to send. The doors are never among them.
  if (limits.some((limit) => limit === "steps_cut" || limit === "entities_cut"))
    lines.push(t("It does more than Spook can show here."));

  if (end.how === "condition_failed")
    lines.push(
      t("It stops early: a condition in its steps says no right now."),
    );
  if (end.how === "error")
    lines.push(t("Something goes wrong in it right now, and it stops there."));
  if (changes === "nothing" && end.how !== "cannot_tell")
    lines.push(
      kind === "automation"
        ? t("This automation changes nothing right now. You can still run it.")
        : t("This script changes nothing right now. You can still run it."),
    );
  else if (unsure.length && end.how !== "cannot_tell")
    lines.push(
      t("Spook is not sure of all of this. It can turn out otherwise."),
    );
  return lines;
}

// What a run does, for somebody who is about to say yes to it.
function runLines(answer: Told, clock: boolean, exact: boolean) {
  const { run, kind } = answer;
  const words = {
    nameOf: naming(answer, exact),
    verbOf: exact ? called : verbOf,
  };
  const when = moments(run.steps, clock);

  // First, every one of them, and each on its own line.
  const doors = new Set([
    ...doorLines(run, when, words),
    ...run.mayReach.map((door) => maybeLine(door, run, when, words)),
  ]);
  const { lines, counted } = restLines(run, when, words);
  const does = [...firstOf(lines, most), ...counted];

  const then = ending(run, kind);
  if (run.end.how === "cannot_tell")
    then.unshift(
      run.doors.length || does.length
        ? later(when.end, t("Spook cannot tell what happens next."))
        : anything(kind),
    );
  else if (!doors.size && !does.length && run.changes !== "nothing")
    then.unshift(anything(kind));

  return [[...doors], does, then];
}

// Everything that has to be read before the button.
export function question(about: {
  kind: Kind;
  // Not there when Spook could not tell anything.
  answer?: Told;
  conditions?: Conditions;
  // What runs, next to what somebody has here: the saved version without their
  // edits, or what is loaded, which can be older than the file.
  runs?: "without_edits" | "loaded";
  // What a script gets, a line for each of its fields.
  values?: string[];
  // Off to compare two questions without how long the delays take.
  clock?: boolean;
  // Every action and ID in full, for when the short way reads the same as what
  // somebody just said yes to.
  exact?: boolean;
}): string {
  const { kind, answer, conditions, runs, values = [] } = about;
  const { clock = true, exact = false } = about;
  const first = [
    runs === "without_edits" &&
      t("Runs the saved version, without your changes."),
    runs === "loaded" &&
      t(
        "Runs what Home Assistant has loaded. Changes in the file since the last reload are not in it.",
      ),
    conditions === "no" &&
      t("Its conditions say no right now. Running it here skips them."),
    conditions === "unknown" &&
      t(
        "Spook cannot tell what its conditions say right now. Running it here skips them.",
      ),
    answer?.run.notes.some(({ code }) => code === "runs_already") &&
      t(
        "It is still running, and does one run at a time. This run would be dropped.",
      ),
  ].filter((line) => typeof line === "string");

  const groups = [
    first,
    values,
    ...(answer ? runLines(answer, clock, exact) : [[anything(kind)]]),
  ];
  return groups
    .filter((lines) => lines.length)
    .map((lines) => lines.join("\n"))
    .join("\n\n");
}
