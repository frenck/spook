import {
  type DecorationOptions,
  type ExtensionContext,
  type MarkdownString,
  OverviewRulerLane,
  type TextDocument,
  type TextEditor,
  type TextEditorDecorationType,
  ThemeColor,
  Uri,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import { firstOf } from "../first-of.ts";
import { homeFormat } from "../home-time.ts";
import { compact } from "../hover/hover-card.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import { detailLabel, outcomeLabel, stepOutcome } from "./presentation.ts";
import {
  elapsed,
  errorHere,
  type Recording,
  type Snapshot,
  stepName,
} from "./recording.ts";
import { failedHere } from "./run-story.ts";
import type { ChangeRow } from "./step-changes.ts";
import type { Step } from "./trace-data.ts";

// One line, however much there is to say. The hover has the rest.
function onOneLine(text: string) {
  return compact(text, 100);
}

function lineLabel(recording: Recording, step: Step) {
  const error = errorHere(recording, step);
  if (!error) return stepOutcome(step);
  return step.outcome === "Failed"
    ? t("Failed here: {0}", onOneLine(error))
    : outcomeLabel(step.outcome) + ": " + onOneLine(error);
}

// The steps on each line, and for a step the ones before it that changed
// variables.
function stepsOnLines(doc: TextDocument, { steps, ranges, changes }: Snapshot) {
  const lines = new Map<number, Step[]>();
  // Keep earlier changes separate. A loop or parallel branch can have
  // different locals, so only cite earlier top-level steps by source line.
  const earlier = new Map<Step, Step[]>();
  let recent: Step[] = [];
  for (const [index, step] of steps.entries()) {
    const span = ranges.get(step.path);
    if (!span) continue;
    const line = doc.positionAt(span.start).line;
    const visits = lines.get(line) ?? [];
    if (recent.length) earlier.set(step, recent);
    if (
      changes?.has(step) &&
      /^(action|sequence)\/\d+$/.test(step.path) &&
      steps[index - 1]?.time !== step.time &&
      steps[index + 1]?.time !== step.time
    )
      recent = [step, ...recent.slice(0, 1)];
    visits.push(step);
    lines.set(line, visits);
  }
  return { lines, earlier };
}

function tellChanges(hover: MarkdownString, changes: ChangeRow[]) {
  hover
    .appendMarkdown("\n\n**")
    .appendText(t("Recorded variable changes"))
    .appendMarkdown("**");
  for (const row of changes) {
    hover
      .appendMarkdown("  \n")
      .appendText(row.label + " = " + row.description);
    const children = (row.children ?? []).map(
      (child) => child.label + " = " + child.description,
    );
    for (const child of firstOf(children, 3))
      hover.appendMarkdown("  \n").appendText("  ↳ " + child);
  }
}

// What a hover says about a step.
function stepHovers(doc: TextDocument, snapshot: Snapshot) {
  const { steps, ranges, run, clock } = snapshot;
  const moment = homeFormat(clock, {
    dateStyle: "medium",
    timeStyle: "medium",
  });

  function tellEarlier(hover: MarkdownString, earlier: Step[]) {
    for (const [index, previous] of earlier.entries()) {
      const span = ranges.get(previous.path)!;
      hover
        .appendMarkdown("\n\n**")
        .appendText(
          t(
            "Earlier change {0} · Line {1} · {2}",
            index + 1,
            doc.positionAt(span.start).line + 1,
            stepName(snapshot, previous),
          ),
        )
        .appendMarkdown("**");
      const rows = snapshot
        .changes!.get(previous)!
        .map((row) => row.label + " = " + row.description);
      for (const row of firstOf(rows, 4))
        hover.appendMarkdown("  \n").appendText(row);
    }
  }

  return (step: Step, visits: Step[], earlier: Step[]) => {
    const hover = cardMarkdown({
      kind: "history",
      title: stepOutcome(step) + " · " + stepName(snapshot, step),
      value: elapsed(step, run),
      id: step.path,
      description: detailLabel(step.detail),
      location: moment.format(step.time),
    });
    const error = errorHere(snapshot, step);
    if (error) hover.appendMarkdown("\n\n").appendText(error);
    if (failedHere(steps, step)) {
      const target = encodeURIComponent(
        JSON.stringify([
          doc.uri.toString(),
          steps.indexOf(step),
          snapshot.generation,
        ]),
      );
      // Everything somebody else wrote in here is plain text.
      hover.isTrusted = { enabledCommands: ["spook.showFullError"] };
      hover
        .appendMarkdown("\n\n[")
        .appendText(t("Show Full Error"))
        .appendMarkdown(`](command:spook.showFullError?${target})`);
    }

    if (visits.length > 1)
      hover
        .appendMarkdown("  \n")
        .appendText(
          t("Visit {0}", visits.indexOf(step) + 1) + " / " + visits.length,
        );

    const changes = snapshot.changes?.get(step);
    if (changes?.length) tellChanges(hover, changes);
    else tellEarlier(hover, earlier);
    return hover;
  };
}

// What a recorded run says in its text: an icon, a label and a hover on every
// line with a step.
export function traceMarks(context: ExtensionContext) {
  const iconPath = (icon: string) =>
    Uri.joinPath(context.extensionUri, "media", `${icon}.svg`);
  function marker(icon: string, color?: string, lightIcon = icon) {
    return window.createTextEditorDecorationType({
      gutterIconPath: iconPath(icon),
      light: { gutterIconPath: iconPath(lightIcon) },
      gutterIconSize: "contain",
      ...(color
        ? {
            overviewRulerColor: new ThemeColor(color),
            overviewRulerLane: OverviewRulerLane.Left,
          }
        : {}),
    });
  }
  const createMarks = () => ({
    failed: marker("fail", "editorOverviewRuler.errorForeground"),
    stopped: marker(
      "trace-stop",
      "editorOverviewRuler.warningForeground",
      "trace-stop-light",
    ),
    triggered: marker(
      "trace-trigger",
      "editorOverviewRuler.infoForeground",
      "trace-trigger-light",
    ),
    passed: marker("pass"),
    recorded: marker("trace-step", undefined, "trace-step-light"),
  });
  // VS Code replaces every row of a decoration type together. Keep loop
  // visits separate so changing one never resends single-visit lines.
  const marks = createMarks();
  const loopMarks = createMarks();
  context.subscriptions.push(
    ...Object.values(marks),
    ...Object.values(loopMarks),
  );

  function markOf(step: Step, visits: Step[]) {
    const icons = visits.length > 1 ? loopMarks : marks;
    if (visits.some((visit) => visit.failed)) return icons.failed;
    switch (step.outcome) {
      case "Timed out":
      case "Disabled":
      case "Not passed":
        return icons.stopped;
      case "Triggered":
        return icons.triggered;
      case "Passed":
        return icons.passed;
      default:
        return icons.recorded;
    }
  }

  // Draws the whole run. What comes back only draws the lines that change when
  // somebody goes to another step.
  function annotate(editor: TextEditor, snapshot: Snapshot) {
    const { steps } = snapshot;
    const { lines, earlier } = stepsOnLines(editor.document, snapshot);
    const hoverFor = stepHovers(editor.document, snapshot);

    function annotation(line: number, visits: Step[], step: Step) {
      const count = visits.length > 1 ? " ×" + visits.length : "";
      const row: DecorationOptions = {
        range: editor.document.lineAt(line).range,
        hoverMessage: hoverFor(step, visits, earlier.get(step) ?? []),
        renderOptions: {
          after: {
            contentText: lineLabel(snapshot, step) + count,
            margin: "0 0 0 2em",
            color: new ThemeColor(
              step.failed ? "editorError.foreground" : "descriptionForeground",
            ),
          },
        },
      };
      return { mark: markOf(step, visits), row };
    }

    const annotations = new Map(
      [...Object.values(marks), ...Object.values(loopMarks)].map((mark) => [
        mark,
        new Map<number, DecorationOptions>(),
      ]),
    );
    const repeated = new Map<Step, number>();
    const displayed = new Map<number, TextEditorDecorationType>();
    let selected = steps[snapshot.index];
    for (const [line, visits] of lines) {
      const step = visits.includes(selected) ? selected : visits.at(-1)!;
      const { mark, row } = annotation(line, visits, step);
      annotations.get(mark)!.set(line, row);
      if (visits.length > 1) {
        // The last visit is already shown when focus is elsewhere.
        for (const visit of visits.slice(0, -1)) repeated.set(visit, line);
        displayed.set(line, mark);
      } else {
        lines.delete(line);
        earlier.delete(step);
      }
    }
    // A refreshed snapshot can reuse an editor and must clear obsolete marks.
    const refresh = painted.has(editor);
    for (const [mark, rows] of annotations)
      if (rows.size || refresh) editor.setDecorations(mark, [...rows.values()]);
    for (const mark of Object.values(marks)) annotations.delete(mark);

    return (next: Step) => {
      if (next === selected) return;
      const previousLine = repeated.get(selected);
      const nextLine = repeated.get(next);
      selected = next;
      if (previousLine === undefined && nextLine === undefined) return;
      const changed = new Set<TextEditorDecorationType>();
      for (const line of new Set([previousLine, nextLine])) {
        if (line === undefined) continue;
        const visits = lines.get(line)!;
        const step = line === nextLine ? next : visits.at(-1)!;
        const { mark, row } = annotation(line, visits, step);
        const oldMark = displayed.get(line)!;
        annotations.get(oldMark)!.delete(line);
        annotations.get(mark)!.set(line, row);
        displayed.set(line, mark);
        changed.add(oldMark);
        changed.add(mark);
      }
      for (const mark of changed)
        editor.setDecorations(mark, [...annotations.get(mark)!.values()]);
    };
  }

  const painted = new WeakMap<
    TextEditor,
    { snapshot: Snapshot; update: ReturnType<typeof annotate> }
  >();

  // With the step that is selected in it.
  return function paint(editor: TextEditor, snapshot: Snapshot) {
    const previous = painted.get(editor);
    if (previous?.snapshot === snapshot)
      previous.update(snapshot.steps[snapshot.index]);
    else painted.set(editor, { snapshot, update: annotate(editor, snapshot) });
  };
}
