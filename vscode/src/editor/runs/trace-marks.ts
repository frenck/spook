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

// A step that changed variables, for the hovers of the steps after it.
type EarlierChange = { step: Step; line: number; rows: ChangeRow[] };
type Visit = { step: Step; earlier: EarlierChange[] };

function visitsByLine(doc: TextDocument, { steps, ranges, changes }: Snapshot) {
  const lines = new Map<number, Visit[]>();
  // Keep earlier changes separate. A loop or parallel branch can have
  // different locals, so only cite earlier top-level steps by source line.
  let earlier: EarlierChange[] = [];
  for (const [index, step] of steps.entries()) {
    const span = ranges.get(step.path);
    if (!span) continue;
    const line = doc.positionAt(span.start).line;
    const visits = lines.get(line);
    if (visits) visits.push({ step, earlier });
    else lines.set(line, [{ step, earlier }]);

    const rows = changes?.get(step);
    if (
      rows &&
      /^(action|sequence)\/\d+$/.test(step.path) &&
      steps[index - 1]?.time !== step.time &&
      steps[index + 1]?.time !== step.time
    )
      earlier = [{ step, line, rows }, ...earlier.slice(0, 1)];
  }
  return lines;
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
  const { steps, run, clock } = snapshot;
  const moment = homeFormat(clock, {
    dateStyle: "medium",
    timeStyle: "medium",
  });

  function tellEarlier(hover: MarkdownString, earlier: EarlierChange[]) {
    for (const [index, { step, line, rows }] of earlier.entries()) {
      hover
        .appendMarkdown("\n\n**")
        .appendText(
          t(
            "Earlier change {0} · Line {1} · {2}",
            index + 1,
            line + 1,
            stepName(snapshot, step),
          ),
        )
        .appendMarkdown("**");
      const values = rows.map((row) => row.label + " = " + row.description);
      for (const row of firstOf(values, 4))
        hover.appendMarkdown("  \n").appendText(row);
    }
  }

  return (visit: Visit, visits: Visit[]) => {
    const { step, earlier } = visit;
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
      // The rest of the hover comes from the recording, and is plain text.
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
          t("Visit {0}", visits.indexOf(visit) + 1) + " / " + visits.length,
        );

    const changes = snapshot.changes?.get(step);
    if (changes?.length) tellChanges(hover, changes);
    else tellEarlier(hover, earlier);
    return hover;
  };
}

// A line that a loop visited more than once, and how it is marked now.
type LoopLine = {
  line: number;
  visits: Visit[];
  mark: TextEditorDecorationType;
};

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

  function markOf(step: Step, visits: Visit[]) {
    const icons = visits.length > 1 ? loopMarks : marks;
    if (visits.some((visit) => visit.step.failed)) return icons.failed;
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
  // the person goes to another step.
  function annotate(editor: TextEditor, snapshot: Snapshot) {
    const hoverFor = stepHovers(editor.document, snapshot);

    function annotation(line: number, visits: Visit[], visit: Visit) {
      const { step } = visit;
      const count = visits.length > 1 ? " ×" + visits.length : "";
      const row: DecorationOptions = {
        range: editor.document.lineAt(line).range,
        hoverMessage: hoverFor(visit, visits),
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

    // What each decoration type draws now, by line.
    const drawn = new Map<
      TextEditorDecorationType,
      Map<number, DecorationOptions>
    >();
    function rowsOf(mark: TextEditorDecorationType) {
      const rows = drawn.get(mark) ?? new Map<number, DecorationOptions>();
      drawn.set(mark, rows);
      return rows;
    }

    // Where each step of a loop is, except the last visit of a line: that is
    // the one a line shows when the selected step is elsewhere.
    const loops = new Map<Step, LoopLine>();
    let selected = snapshot.steps[snapshot.index];
    for (const [line, visits] of visitsByLine(editor.document, snapshot)) {
      const last = visits[visits.length - 1];
      const visit = visits.find(({ step }) => step === selected) ?? last;
      const { mark, row } = annotation(line, visits, visit);
      rowsOf(mark).set(line, row);
      if (visits.length === 1) continue;
      const loop = { line, visits, mark };
      for (const { step } of visits.slice(0, -1)) loops.set(step, loop);
    }

    // A refreshed snapshot can reuse an editor and must clear obsolete marks.
    const refresh = painted.has(editor);
    for (const mark of [...Object.values(marks), ...Object.values(loopMarks)]) {
      const rows = rowsOf(mark);
      if (rows.size || refresh) editor.setDecorations(mark, [...rows.values()]);
    }
    for (const mark of Object.values(marks)) drawn.delete(mark);

    return (next: Step) => {
      if (next === selected) return;
      const before = loops.get(selected);
      const after = loops.get(next);
      selected = next;

      const changed = new Set<TextEditorDecorationType>();
      for (const loop of new Set([before, after])) {
        if (!loop) continue;
        const { line, visits } = loop;
        const last = visits[visits.length - 1];
        const visit = visits.find(({ step }) => step === next) ?? last;
        const { mark, row } = annotation(line, visits, visit);
        rowsOf(loop.mark).delete(line);
        rowsOf(mark).set(line, row);
        changed.add(loop.mark);
        changed.add(mark);
        loop.mark = mark;
      }
      for (const mark of changed)
        editor.setDecorations(mark, [...rowsOf(mark).values()]);
    };
  }

  const painted = new WeakMap<
    TextEditor,
    { snapshot: Snapshot; update: ReturnType<typeof annotate> }
  >();

  // Marks the text with the step that is selected in the snapshot.
  return function paint(editor: TextEditor, snapshot: Snapshot) {
    const previous = painted.get(editor);
    if (previous?.snapshot === snapshot)
      previous.update(snapshot.steps[snapshot.index]);
    else painted.set(editor, { snapshot, update: annotate(editor, snapshot) });
  };
}
