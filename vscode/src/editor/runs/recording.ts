import type { TextDocument, Uri } from "vscode";

import { locale } from "../../i18n.ts";
import type { HomeClock } from "../home-time.ts";
import type { RecordedInputs } from "./input-diff.ts";
import { failedHere, type Story } from "./run-story.ts";
import type { ChangeRow } from "./step-changes.ts";
import type { Run, Step } from "./trace-data.ts";
import type { traceRanges } from "./trace-paths.ts";

export type RunSource = {
  home: string;
  domain: "automation" | "script";
  key: string;
  id: string;
  source: Uri;
};

export type Recording = RunSource & {
  inputs?: RecordedInputs;
  changes?: ReadonlyMap<Step, ChangeRow[]>;
  // Cleaned by Spook in Home Assistant. The practice home does not have these.
  errors?: ReadonlyMap<Step, string>;
  clock: HomeClock;
  story: Story;
  // From before what is saved now, and it did something else.
  older?: boolean;
  text: string;
  run: Run;
  steps: Step[];
  ranges: ReturnType<typeof traceRanges>;
  labels: ReadonlyMap<string, string>;
};

// A recording that is open, with the step that is selected. What a link in it
// says is only about the generation it was made for.
export type Snapshot = Recording & { index: number; generation: number };

export function elapsed(step: Step, run: Run) {
  return (
    "+" + Math.max(0, step.time - run.start).toLocaleString(locale) + " ms"
  );
}

export function stepName(recording: Recording, step: Step) {
  return recording.labels.get(step.path) ?? step.path;
}

export function errorHere({ steps, errors }: Recording, step: Step) {
  return failedHere(steps, step) ? errors?.get(step) : undefined;
}

// A step without a line of its own is part of the step around it.
export function lineOf(doc: TextDocument, { ranges }: Recording) {
  return ({ path }: Step) => {
    for (
      let at = path;
      at;
      at = at.slice(0, Math.max(0, at.lastIndexOf("/")))
    ) {
      const span = ranges.get(at);
      if (span) return doc.positionAt(span.start).line + 1;
    }
  };
}
