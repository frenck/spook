import { CodeLens, type TextDocument, workspace } from "vscode";

import { t } from "../../i18n.ts";
import { homeClockNotice } from "../home-time.ts";
import { practiceHome } from "../practice/hallway.ts";
import { lineOf, type Snapshot } from "./recording.ts";
import { failedHere, runSentence } from "./run-story.ts";

// What the first line of a run says about all of it.
function heading(doc: TextDocument, snapshot: Snapshot) {
  const at = doc.lineAt(0).range;
  // Without a command, a lens is only text.
  const says = (title: string) => new CodeLens(at, { title, command: "" });
  const result = [says(runSentence(snapshot, lineOf(doc, snapshot)))];
  const { steps, story, older, clock } = snapshot;
  if (story.error && !steps.some((step) => failedHere(steps, step)))
    result.push(
      new CodeLens(at, {
        title: t("Show Full Error"),
        command: "spook.showFullError",
        arguments: [doc.uri.toString(), -1, snapshot.generation],
      }),
    );
  if (older)
    result.push(
      says(t("This run is from before your last save.")),
      new CodeLens(at, {
        title: t("Compare with Draft"),
        command: "spook.compareTrace",
      }),
    );
  const notice = homeClockNotice(clock);
  if (notice) result.push(says(notice));
  return result;
}
// One lens per line and kind: a repeat can visit the same step many times.
export function traceLenses(doc: TextDocument, snapshot: Snapshot) {
  const uri = doc.uri.toString();
  const titles = {
    follow: "$(call-outgoing) " + t("Follow called run"),
    failure: "$(error) " + t("Failed here · Open in draft"),
    error: t("Show Full Error"),
    condition: t("Condition not met · Open in draft"),
  };
  type Kind = keyof typeof titles;
  const found = new Map<
    string,
    { line: number; kind: Kind; index: number; visits: number }
  >();
  function record(line: number, kind: Kind, index: number) {
    const key = line + "/" + kind;
    const previous = found.get(key);
    if (!previous) {
      found.set(key, { line, kind, index, visits: 1 });
      return;
    }
    previous.visits++;
    // Open the first issue of each kind, but follow the latest call.
    if (kind === "follow") previous.index = index;
  }
  snapshot.steps.forEach((step, index) => {
    if (!step.child && !step.failed && step.outcome !== "Not passed") return;
    const span = snapshot.ranges.get(step.path);
    if (!span) return;
    const line = doc.positionAt(span.start).line;
    if (step.child) record(line, "follow", index);
    if (step.failed) {
      record(line, "failure", index);
      if (failedHere(snapshot.steps, step)) record(line, "error", index);
    } else if (step.outcome === "Not passed") record(line, "condition", index);
  });
  const onLines = Array.from(
    found.values(),
    ({ line, kind, index, visits }) =>
      new CodeLens(doc.lineAt(line).range, {
        title:
          titles[kind] + (visits > 1 && kind !== "error" ? " ×" + visits : ""),
        command: "spook.traceStepLens",
        arguments: [
          uri,
          index,
          kind === "follow" || kind === "error" ? kind : "source",
          snapshot.generation,
        ],
      }),
  );
  const result = [...heading(doc, snapshot), ...onLines];
  // Copilot reads a run through the connected home, which this is not.
  if (
    snapshot.home !== practiceHome &&
    workspace.isTrusted &&
    !workspace.getConfiguration("chat").get("disableAIFeatures", false)
  ) {
    // Prefer a failure over an expected false branch on the same line.
    const issues = new Map<number, number>();
    for (const { line, kind, index } of found.values())
      if (kind === "failure" || (kind === "condition" && !issues.has(line)))
        issues.set(line, index);
    for (const [line, index] of issues)
      result.push(
        new CodeLens(doc.lineAt(line).range, {
          title: "$(sparkle) " + t("Explain with Copilot…"),
          command: "spook.traceStepLens",
          arguments: [uri, index, "explain", snapshot.generation],
        }),
      );
  }
  return result;
}
