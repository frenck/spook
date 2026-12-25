import { locale, t } from "../../i18n.ts";
import { showFailure } from "../open-update.ts";
import {
  CodeLens,
  EventEmitter,
  OverviewRulerLane,
  commands,
  languages,
  Range,
  Selection,
  StatusBarAlignment,
  TextEditorRevealType,
  ThemeColor,
  Uri,
  window,
  workspace,
  type DecorationOptions,
  type ExtensionContext,
  type TextEditor,
  type TextEditorDecorationType,
} from "vscode";
import { outcomeLabel, stepOutcome, detailLabel } from "./presentation.ts";
import { accessible } from "../accessibility.ts";
import { firstOf } from "../first-of.ts";
import { homeClockNotice, homeFormat, type HomeClock } from "../home-time.ts";
import {
  registerTraceNavigation,
  type MatchesDraft,
  type ReopenDraft,
} from "./trace-navigation.ts";
import type { Remote } from "../../connection/session.ts";
import { practiceHome } from "../practice/hallway.ts";
import { stepChanges, type ChangeRow } from "./step-changes.ts";
import type { RecordedInputs } from "./input-diff.ts";
import { registerRunDiff } from "./run-diff.ts";
import {
  failedHere,
  fatalStep,
  fullError,
  runSentence,
  type Story,
} from "./run-story.ts";
import { showFullError } from "./full-error.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import type { traceRanges } from "./trace-paths.ts";
import {
  initialStep,
  runTimestamp,
  type Run,
  type Step,
  type RecordedVisit,
} from "./trace-data.ts";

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
  // Cleaned by Spook in Home Assistant. An older one does not have these.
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

type Snapshot = Recording & { index: number; generation: number };

function elapsed(step: Step, run: Run) {
  return (
    "+" + Math.max(0, step.time - run.start).toLocaleString(locale) + " ms"
  );
}

function stepName(recording: Recording, step: Step) {
  return recording.labels.get(step.path) ?? step.path;
}

// One line, however much there is to say. The hover has the rest.
function onOneLine(text: string) {
  return text.length > 100 ? text.slice(0, 99) + "…" : text;
}

function errorHere({ steps, errors }: Recording, step: Step) {
  return failedHere(steps, step) ? errors?.get(step) : undefined;
}

function lineLabel(recording: Recording, step: Step) {
  const error = errorHere(recording, step);
  if (!error) return stepOutcome(step);
  return step.outcome === "Failed"
    ? t("Failed here: {0}", onOneLine(error))
    : outcomeLabel(step.outcome) + ": " + onOneLine(error);
}

function stepIcon(step: Step) {
  if (step.failed) return "$(error) ";
  return step.child ? "$(call-outgoing) " : "";
}

// A step without a line of its own is part of the step around it.
function lineOf(doc: TextEditor["document"], { ranges }: Recording) {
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

export function registerTraceViewer(
  context: ExtensionContext,
  reopen: ReopenDraft,
  choose: (
    doc: TextEditor["document"],
    source: RunSource,
    exclude: Run,
  ) => Promise<Recording | undefined>,
  follow: (
    doc: TextEditor["document"],
    source: Recording,
    step: Step | undefined,
    direct?: boolean,
  ) => Promise<void>,
  matches: MatchesDraft,
  // The connected home, or the one a recorded run belongs to.
  current: (home: string) => Remote | undefined = () => undefined,
) {
  const compare = registerRunDiff(context);
  const lensesChanged = new EventEmitter<void>();
  let generation = 0;
  const opening = new Map<string, number>();
  const snapshots = new Map<string, Snapshot>();
  const navigate = registerTraceNavigation(context, snapshots, reopen, matches);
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
  const focus = window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new ThemeColor("editor.findMatchHighlightBackground"),
  });
  const status = window.createStatusBarItem(StatusBarAlignment.Right, 51);
  status.name = t("Spook recorded run");
  status.command = "spook.traceSteps";

  function annotate(editor: TextEditor, snapshot: Snapshot) {
    const { steps, ranges, run, clock } = snapshot;
    const moment = homeFormat(clock, {
      dateStyle: "medium",
      timeStyle: "medium",
    });
    const lines = new Map<number, Step[]>();
    // Keep earlier changes separate. A loop or parallel branch can have
    // different locals, so only cite earlier top-level steps by source line.
    const earlier = new Map<Step, Step[]>();
    let recent: Step[] = [];
    for (const [index, step] of steps.entries()) {
      const span = ranges.get(step.path);
      if (!span) continue;
      const line = editor.document.positionAt(span.start).line;
      const visits = lines.get(line) ?? [];
      if (recent.length) earlier.set(step, recent);
      if (
        snapshot.changes?.has(step) &&
        /^(action|sequence)\/\d+$/.test(step.path) &&
        steps[index - 1]?.time !== step.time &&
        steps[index + 1]?.time !== step.time
      )
        recent = [step, ...recent.slice(0, 1)];
      visits.push(step);
      lines.set(line, visits);
    }
    function annotation(line: number, visits: Step[], step: Step) {
      const icons = visits.length > 1 ? loopMarks : marks;
      const count = visits.length > 1 ? " ×" + visits.length : "";
      const mark = visits.some((visit) => visit.failed)
        ? icons.failed
        : ["Timed out", "Disabled", "Not passed"].includes(step.outcome)
          ? icons.stopped
          : step.outcome === "Triggered"
            ? icons.triggered
            : step.outcome === "Passed"
              ? icons.passed
              : icons.recorded;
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
            editor.document.uri.toString(),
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
      if (changes?.length) {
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
      if (!changes?.length) {
        for (const [index, previous] of (earlier.get(step) ?? []).entries()) {
          const span = ranges.get(previous.path)!;
          hover
            .appendMarkdown("\n\n**")
            .appendText(
              t(
                "Earlier change {0} · Line {1} · {2}",
                index + 1,
                editor.document.positionAt(span.start).line + 1,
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
      const row: DecorationOptions = {
        range: editor.document.lineAt(line).range,
        hoverMessage: hover,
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
      return { mark, row };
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

  function select(
    editor: TextEditor,
    snapshot: Snapshot,
    index: number,
    jump = true,
  ) {
    const { steps, ranges, run } = snapshot;
    const step = steps[index];
    const sentence = runSentence(snapshot, lineOf(editor.document, snapshot));
    snapshot.index = index;
    const previous = painted.get(editor);
    if (previous?.snapshot === snapshot) previous.update(step);
    else painted.set(editor, { snapshot, update: annotate(editor, snapshot) });
    const span = step && ranges.get(step.path);
    const range =
      span &&
      new Range(
        editor.document.positionAt(span.start),
        editor.document.positionAt(span.end),
      );
    editor.setDecorations(
      focus,
      range ? [editor.document.lineAt(range.start).range] : [],
    );
    if (range && jump) {
      editor.selection = new Selection(range.start, range.start);
      editor.revealRange(range, TextEditorRevealType.InCenterIfOutsideViewport);
    }
    status.text =
      "$(history) " +
      t(run.outcome) +
      (step
        ? " · " +
          (index + 1) +
          "/" +
          steps.length +
          " · " +
          stepOutcome(step) +
          (range ? "" : " · " + t("No source"))
        : " · " + t("No steps"));
    status.accessibilityInformation = accessible(
      t("Recorded run"),
      t(run.outcome),
      step
        ? t("Step {0} of {1}", index + 1, steps.length)
        : t("No recorded steps"),
      step && stepOutcome(step),
      step && !range && t("Source unavailable"),
      step && t("Browse recorded steps"),
      sentence,
    );
    status.tooltip = [
      sentence,
      runTimestamp(snapshot.clock, run),
      step && stepName(snapshot, step),
      step?.path,
      detailLabel(step?.detail),
      t("Browse recorded steps"),
    ]
      .filter(Boolean)
      .join("\n");
    status.show();
  }

  function jumpToIssue(
    editor: TextEditor,
    snapshot: Snapshot,
    direction: -1 | 1,
  ) {
    const { steps, index } = snapshot;
    // Visit order matters. Repeats can fail more than once at the same path.
    const issue = (step: Step) => step.failed || step.outcome === "Not passed";
    for (
      let i = index + direction;
      i >= 0 && i < steps.length;
      i += direction
    ) {
      if (issue(steps[i])) return select(editor, snapshot, i);
    }

    void window.showInformationMessage(
      !steps.length
        ? t("Home Assistant recorded no steps for this run.")
        : steps.some(issue)
          ? direction === 1
            ? t("No later failed steps or unmet conditions in this run.")
            : t("No earlier failed steps or unmet conditions in this run.")
          : t("This run has no recorded failures or unmet conditions."),
    );
  }

  // What the first line of a run says about all of it.
  function heading(doc: TextEditor["document"], snapshot: Snapshot) {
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
  function lenses(doc: TextEditor["document"], snapshot: Snapshot) {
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
      } else if (step.outcome === "Not passed")
        record(line, "condition", index);
    });
    const onLines = Array.from(
      found.values(),
      ({ line, kind, index, visits }) =>
        new CodeLens(doc.lineAt(line).range, {
          title:
            titles[kind] +
            (visits > 1 && kind !== "error" ? " ×" + visits : ""),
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

  // Read again for this one time. Nothing of it stays behind.
  async function tellError(editor: TextEditor, s: Snapshot, index?: number) {
    const remote = current(s.home);
    if (!remote || remote.home !== s.home)
      return void window.showInformationMessage(
        t("Connect to the original home to see the full error."),
      );
    const selected = s.steps[index ?? s.index];
    const step = selected?.failed ? selected : fatalStep(s.steps);
    const value = await remote.client
      .request("trace/get", {
        domain: s.domain,
        item_id: s.key,
        run_id: s.run.id,
      })
      .catch(() => undefined);
    if (
      remote !== current(s.home) ||
      window.activeTextEditor !== editor ||
      snapshots.get(editor.document.uri.toString()) !== s
    )
      return;
    if (!value)
      return void window.showInformationMessage(
        t(
          "Could not load this run. Home Assistant may have removed it from history.",
        ),
      );
    const error = fullError(value, step);
    if (error) return showFullError(error);
    void window.showInformationMessage(
      t("Home Assistant recorded no error for this run."),
    );
  }

  function activate(editor?: TextEditor) {
    const snapshot = editor && snapshots.get(editor.document.uri.toString());
    if (!snapshot || !editor) {
      status.hide();
      return;
    }
    select(editor, snapshot, snapshot.index, false);
  }
  function command(
    name: string,
    action: (editor: TextEditor, snapshot: Snapshot) => unknown,
  ) {
    return commands.registerCommand("spook." + name, () => {
      const editor = window.activeTextEditor;
      const snapshot = editor && snapshots.get(editor.document.uri.toString());
      if (snapshot && editor) return action(editor, snapshot);
    });
  }
  context.subscriptions.push(
    lensesChanged,
    ...Object.values(marks),
    ...Object.values(loopMarks),
    focus,
    status,
    workspace.registerTextDocumentContentProvider("spook-trace", {
      provideTextDocumentContent(uri) {
        return snapshots.get(uri.toString())?.text;
      },
    }),
    workspace.onDidCloseTextDocument((doc) => {
      snapshots.delete(doc.uri.toString());
      opening.delete(doc.uri.toString());
    }),
    window.onDidChangeActiveTextEditor(activate),
    command("previousTraceStep", (editor, s) =>
      select(editor, s, Math.max(0, s.index - 1)),
    ),
    command("nextTraceStep", (editor, s) =>
      select(editor, s, Math.max(0, Math.min(s.steps.length - 1, s.index + 1))),
    ),
    // From the hover with the step it is about, or for the selected step.
    commands.registerCommand(
      "spook.showFullError",
      (uri?: unknown, index?: unknown, expected?: unknown) => {
        const editor = window.activeTextEditor;
        const key = editor?.document.uri.toString();
        const snapshot = key && snapshots.get(key);
        if (!editor || !snapshot) return;
        if (typeof uri !== "string") return tellError(editor, snapshot);
        if (uri !== key || snapshot.generation !== expected) return;
        return tellError(editor, snapshot, Number(index));
      },
    ),
    command("previousRunIssue", (editor, s) => jumpToIssue(editor, s, -1)),
    command("nextRunIssue", (editor, s) => jumpToIssue(editor, s, 1)),
    command("traceVariables", async (editor, s) => {
      const step = s.steps[s.index];
      if (!step)
        return window.showInformationMessage(
          t("Home Assistant recorded no steps for this run."),
        );
      const remote = current(s.home);
      if (!remote || remote.home !== s.home)
        return window.showInformationMessage(
          t("Connect to the original home to inspect recorded variables."),
        );
      const value = await remote.client
        .request("trace/get", {
          domain: s.domain,
          item_id: s.key,
          run_id: s.run.id,
        })
        .catch(() => undefined);
      if (
        remote !== current(s.home) ||
        window.activeTextEditor !== editor ||
        editor.document.isClosed ||
        snapshots.get(editor.document.uri.toString()) !== s ||
        s.steps[s.index] !== step
      )
        return;
      const changes = stepChanges(value, s, step);
      if (!changes)
        return window.showInformationMessage(
          t(
            "This recorded visit is no longer available or cannot be uniquely identified.",
          ),
        );
      if (!changes.length)
        return window.showInformationMessage(
          t("Home Assistant recorded no variable changes for this visit."),
        );
      await window.showQuickPick(changes, {
        title:
          t("Recorded changes · Step {0}", s.index + 1) +
          " · " +
          stepName(s, step),
        placeHolder: t(
          "Only changes at this visit are shown. Text and payload contents stay hidden.",
        ),
        matchOnDescription: true,
      });
    }),
    command("traceSteps", async (editor, s) => {
      if (!s.steps.length) {
        void window.showInformationMessage(
          t("Home Assistant recorded no steps for this run."),
        );
        return;
      }
      const pick = await window.showQuickPick(
        s.steps.map((step, index) => ({
          label: index + 1 + ". " + stepIcon(step) + stepName(s, step),
          description: stepOutcome(step) + " · " + elapsed(step, s.run),
          detail: [
            step.path,
            !s.ranges.has(step.path) && t("No source"),
            errorHere(s, step),
            step.child
              ? t("Show Linked Runs to follow this call")
              : detailLabel(step.detail),
          ]
            .filter(Boolean)
            .join(" · "),
          index,
        })),
        {
          title: t("Recorded steps") + " · " + t(s.run.outcome),
          matchOnDescription: true,
          matchOnDetail: true,
        },
      );
      if (pick && window.activeTextEditor === editor)
        select(editor, s, pick.index);
    }),
    languages.registerCodeLensProvider(
      { scheme: "spook-trace" },
      {
        onDidChangeCodeLenses: lensesChanged.event,
        provideCodeLenses(doc) {
          const snapshot = snapshots.get(doc.uri.toString());
          return snapshot && lenses(doc, snapshot);
        },
      },
    ),
    // Not contributed: CodeLenses pass the document and step they belong to.
    commands.registerCommand(
      "spook.traceStepLens",
      async (
        uri: string,
        index: number,
        action: "follow" | "source" | "explain" | "error",
        expected: number,
      ) => {
        const editor = window.activeTextEditor;
        const snapshot = snapshots.get(uri);
        if (
          !editor ||
          !snapshot ||
          snapshot.generation !== expected ||
          editor.document.uri.toString() !== uri ||
          !snapshot.steps[index]
        )
          return;
        if (action === "explain" && !workspace.isTrusted) return;
        select(editor, snapshot, index);
        if (action === "explain")
          return commands.executeCommand(
            "spook.askCopilot",
            editor.document.uri,
          );
        if (action === "error") return tellError(editor, snapshot, index);
        if (action === "source")
          return navigate(editor, snapshot, snapshot.steps[index].path);
        try {
          await follow(editor.document, snapshot, snapshot.steps[index], true);
        } catch (error) {
          showFailure(error, t("Could not follow this call."));
        }
      },
    ),
    command("linkedRuns", async (editor, s) => {
      try {
        await follow(editor.document, s, s.steps[s.index]);
      } catch (error) {
        showFailure(error, t("Could not follow this run."));
      }
    }),
    command("compareRuns", async (editor, s) => {
      try {
        const remote = current(s.home);
        const other = await choose(editor.document, s, s.run);
        if (
          other &&
          remote &&
          remote === current(s.home) &&
          remote.home === s.home &&
          !editor.document.isClosed &&
          window.activeTextEditor === editor &&
          snapshots.get(editor.document.uri.toString()) === s
        )
          await compare(s, other);
      } catch (error) {
        void window.showErrorMessage(
          error instanceof Error
            ? error.message
            : t("Could not compare recorded runs."),
        );
      }
    }),
    command("compareTrace", (editor, s) => navigate(editor, s)),
    command("openTraceStep", (editor, s) =>
      navigate(editor, s, s.steps[s.index]?.path),
    ),
  );

  async function show(recording: Recording, visit?: RecordedVisit) {
    const { run, source, steps } = recording;
    let match = -1;
    if (visit) {
      for (const [index, step] of steps.entries()) {
        if (step.path !== visit.path || step.time !== visit.time) continue;
        if (match >= 0) {
          void window.showInformationMessage(
            t(
              "Multiple visits share this step and timestamp. Open the run directly to review them.",
            ),
          );
          return;
        }
        match = index;
      }
      if (match < 0)
        void window.showInformationMessage(
          t("This run changed. The matching visit is no longer available."),
        );
    }
    const previous = workspace.textDocuments.find((doc) => {
      const saved = snapshots.get(doc.uri.toString());
      return (
        saved &&
        saved.source.toString() === source.toString() &&
        saved.home === recording.home &&
        saved.domain === recording.domain &&
        saved.key === recording.key &&
        saved.id === recording.id &&
        saved.run.id === run.id &&
        saved.text === recording.text
      );
    });
    const stamp = homeFormat(recording.clock, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      fractionalSecondDigits: 3,
    }).format(run.start);
    const uri =
      previous?.uri ??
      Uri.from({
        scheme: "spook-trace",
        authority: crypto.randomUUID(),
        path: source.path.replace(
          /\.yaml$/,
          " · " + t("Run") + " " + stamp + ".yaml",
        ),
      });
    const snapshot = {
      ...recording,
      generation: ++generation,
      index: match >= 0 ? match : initialStep(steps),
    };
    const key = uri.toString();
    opening.set(key, snapshot.generation);
    // Only new documents need content during open. Keep the existing
    // snapshot live until a refresh has successfully revealed its editor.
    if (!previous) snapshots.set(key, snapshot);
    try {
      const doc = await workspace.openTextDocument(uri);
      if (opening.get(key) !== snapshot.generation) return;
      const editor = await window.showTextDocument(doc, { preview: false });
      if (opening.get(key) !== snapshot.generation) return;
      snapshots.set(key, snapshot);
      if (previous) lensesChanged.fire();
      select(editor, snapshot, snapshot.index);
    } catch (error) {
      if (!previous && snapshots.get(key) === snapshot) snapshots.delete(key);
      throw error;
    } finally {
      if (opening.get(key) === snapshot.generation) opening.delete(key);
    }
  }
  return Object.assign(show, {
    snapshot: (uri: Uri) => snapshots.get(uri.toString()),
  });
}
