import { countText, t } from "../../i18n.ts";
import type { Fact } from "./facts.ts";
import type { Piece, Speaker } from "./speaker.ts";

// A step, trigger or condition in an automation or script. With a run, it is
// a place in what that run was made of.
export type Place = {
  id: string;
  key?: string;
  path: string;
  runId?: string;
  // What was at that place, for one that no run recorded.
  trigger?: Fact;
};

export type KeptRun = { id: string; key: string; runId: string; at: number };

export type Row<Line = Place> = {
  text: Piece[];
  more?: Piece[][];
  // The rows below this one belong to it.
  rows?: Row<Line>[];
  line?: Line;
  run?: KeptRun;
  // What this rests on, where that makes a difference.
  source?: string;
};

export type Story<Line = Place> = {
  heading: string;
  rows: Row<Line>[];
  notes: string[];
};

// What a limit in the answer means for how much of it is known.
export function limitNotes(limits: string[]) {
  const notes: Record<string, () => string> = {
    no_recorder: () =>
      t(
        "The recorder is off or busy. This is only from how it is now and from kept runs.",
      ),
    recorder_silent: () =>
      t("The recorder stopped answering, so this can be incomplete."),
    attributes_only: () =>
      t(
        "Without the recorder, only the last change of its attributes is known. When its state changed is not.",
      ),
    written_twice: () =>
      t(
        "It was written more than once at nearly the same moment. The records do not say which one this is.",
      ),
    links_cut: () => t("Some steps in between are left out."),
    window_cut: () =>
      t("The recorder keeps nothing from before that, so it starts there."),
    findings_cut: () => t("Only the most recent ones are shown."),
    triggers_cut: () => t("Not every trigger is shown."),
  };
  return limits.flatMap((limit) =>
    Object.hasOwn(notes, limit) ? [notes[limit]()] : [],
  );
}

// Nothing to tell is not the same as not being able to look, so each has its
// own words.
export function problemStory(
  problem: string,
  {
    id,
    keepDays,
    leftOut,
  }: { id: string; keepDays?: number; leftOut: boolean },
  speak: Speaker,
  heading: string,
): Story {
  const words: Record<string, () => string> = {
    no_state: () => t("Home Assistant has no state of it now."),
    only_the_last_change: () =>
      t(
        "The recorder is off, so only the last change is known, and that one is from after this moment.",
      ),
    not_on_record: () => t("There is no change of it on record at that time."),
    no_window: () => t("That moment has not been there yet."),
    not_loaded: () =>
      t(
        "Home Assistant has not loaded this automation, so it cannot run. Its YAML can hold a mistake, or it is disabled.",
      ),
    not_kept: () => t("That is from before what the recorder keeps."),
    too_slow: () =>
      t(
        "Your home could not look it up in time. That says nothing about what happened. Ask again, or ask about a shorter time.",
      ),
  };
  const known = Object.hasOwn(words, problem)
    ? words[problem]()
    : t("Spook gave an answer this extension cannot read.");

  const notes = [];
  if (problem === "not_on_record" || problem === "not_kept") {
    if (leftOut) notes.push(leftOutNote(speak.name(id)));
    else if (keepDays !== undefined) notes.push(keepNote(keepDays));
  }
  return { heading, rows: [{ text: [known] }], notes };
}

export function leftOutNote(name: string) {
  return t("The recorder is told to leave {0} out.", name);
}

export function keepNote(days: number) {
  return countText(
    days,
    "The recorder keeps {0} day.",
    "The recorder keeps {0} days.",
  );
}
