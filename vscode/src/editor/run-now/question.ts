import { t } from "../../i18n.ts";
import type { DryRunAnswer, Kind, Run } from "../dry-run/facts.ts";
import { firstOf } from "../first-of.ts";
import {
  doorLines,
  later,
  maybeLine,
  moments,
  restLines,
  type NameOf,
} from "./lines.ts";

// What a home that was asked says, where there is something to ask about.
export type Told = Extract<DryRunAnswer, { told: "run" }>;

// What the conditions at the top say now. Run skips them.
export type Conditions = "yes" | "no" | "unknown";

const most = 8;

// The names in one question. Two things with the same name get their ID too:
// only one of them is the garage door somebody thinks of.
function naming({ entities }: Told): NameOf {
  // A name is of the home. It gets one line, whatever is in it.
  const plain = (id: string) =>
    entities.get(id)?.name.replace(/\s+/g, " ").trim() || id;
  const seen = new Map<string, number>();
  for (const id of entities.keys())
    seen.set(plain(id), (seen.get(plain(id)) ?? 0) + 1);

  return (id) => {
    const name = plain(id);
    return name !== id && (seen.get(name) ?? 0) > 1 ? `${name} (${id})` : name;
  };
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
function runLines(answer: Told, clock: boolean) {
  const { run, kind } = answer;
  const nameOf = naming(answer);
  const when = moments(run.steps, clock);

  // First, every one of them, and each on its own line.
  const doors = new Set([
    ...doorLines(run, when, nameOf),
    ...run.mayReach.map((door) => maybeLine(door, run, when, nameOf)),
  ]);
  const { lines, counted } = restLines(run, when, nameOf);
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
}): string {
  const { kind, answer, conditions, runs, values = [], clock = true } = about;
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
    ...(answer ? runLines(answer, clock) : [[anything(kind)]]),
  ];
  return groups
    .filter((lines) => lines.length)
    .map((lines) => lines.join("\n"))
    .join("\n\n");
}
