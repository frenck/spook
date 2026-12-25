import {
  commands,
  type ExtensionContext,
  languages,
  Selection,
  StatusBarAlignment,
  type StatusBarItem,
  type TextDocument,
  type TextEditor,
  type TextEditorDecorationType,
  TextEditorRevealType,
  ThemeColor,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import { showFailure } from "../open-update.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { showFullError } from "./full-error.ts";
import { detailLabel, stepOutcome } from "./presentation.ts";
import {
  elapsed,
  errorHere,
  lineOf,
  type Recording,
  type RunSource,
  type Snapshot,
  stepName,
} from "./recording.ts";
import { registerRunDiff } from "./run-diff.ts";
import { fatalStep, fullError, runSentence } from "./run-story.ts";
import { stepChanges } from "./step-changes.ts";
import {
  initialStep,
  type RecordedVisit,
  type Run,
  type Step,
} from "./trace-data.ts";
import { TraceDocuments, traceScheme } from "./trace-documents.ts";
import { traceLenses } from "./trace-lenses.ts";
import { traceMarks } from "./trace-marks.ts";
import {
  type MatchesDraft,
  registerTraceNavigation,
  type ReopenDraft,
} from "./trace-navigation.ts";
import { traceStatus } from "./trace-status.ts";

// What the rest of the editor does for a run that is open.
type TraceActions = {
  reopen: ReopenDraft;
  matches: MatchesDraft;
  choose: (
    doc: TextDocument,
    source: RunSource,
    exclude: Run,
  ) => Promise<Recording | undefined>;
  // With `direct`, to the one run that this step called.
  follow: (
    doc: TextDocument,
    source: Recording,
    step: Step | undefined,
    direct?: boolean,
  ) => Promise<void>;
  // The connected home, or the one a recorded run belongs to.
  current: (home: string) => Remote | undefined;
};

type LensAction = "follow" | "source" | "explain" | "error";

const inform = (message: string) => void window.showInformationMessage(message);

const isIssue = (step: Step) => step.failed || step.outcome === "Not passed";

const goneText = () =>
  t(
    "Could not load this run. Home Assistant may have removed it from history.",
  );

function stepIcon(step: Step) {
  if (step.failed) return "$(error) ";
  return step.child ? "$(call-outgoing) " : "";
}

function noIssueText(steps: Step[], direction: -1 | 1) {
  if (!steps.length) return t("Home Assistant recorded no steps for this run.");
  if (!steps.some(isIssue))
    return t("This run has no recorded failures or unmet conditions.");
  return direction === 1
    ? t("No later failed steps or unmet conditions in this run.")
    : t("No earlier failed steps or unmet conditions in this run.");
}

// Shows recorded runs, each with a selected step. That step has the cursor, the
// status bar, and what the commands are about.
class TraceViewer {
  private readonly actions: TraceActions;
  private readonly documents = new TraceDocuments();
  private readonly navigate: ReturnType<typeof registerTraceNavigation>;
  private readonly compare: ReturnType<typeof registerRunDiff>;
  private readonly paint: ReturnType<typeof traceMarks>;
  private readonly focus: TextEditorDecorationType;
  private readonly status: StatusBarItem;

  constructor(context: ExtensionContext, actions: TraceActions) {
    this.actions = actions;
    this.compare = registerRunDiff(context);
    this.navigate = registerTraceNavigation(
      context,
      this.documents.snapshots,
      actions.reopen,
      actions.matches,
    );
    this.paint = traceMarks(context);
    this.focus = window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new ThemeColor("editor.findMatchHighlightBackground"),
    });
    this.status = window.createStatusBarItem(StatusBarAlignment.Right, 51);
    this.status.name = t("Spook recorded run");
    this.status.command = "spook.traceSteps";
    context.subscriptions.push(
      this.documents.changed,
      this.focus,
      this.status,
      ...this.providers(),
      ...this.commands(),
    );
  }

  snapshot(uri: Uri) {
    return this.documents.snapshots.get(uri.toString());
  }

  async show(recording: Recording, visit?: RecordedVisit) {
    const index = visit
      ? visitIndex(recording.steps, visit)
      : initialStep(recording.steps);
    if (index === undefined) return;
    await this.documents.open(recording, index, (editor, snapshot) =>
      this.select(editor, snapshot, index),
    );
  }

  private providers() {
    const { documents } = this;
    return [
      workspace.registerTextDocumentContentProvider(traceScheme, {
        provideTextDocumentContent: (uri) => this.snapshot(uri)?.text,
      }),
      workspace.onDidCloseTextDocument((doc) => documents.closed(doc)),
      window.onDidChangeActiveTextEditor((editor) => this.activate(editor)),
      languages.registerCodeLensProvider(
        { scheme: traceScheme },
        {
          onDidChangeCodeLenses: documents.changed.event,
          provideCodeLenses(doc) {
            const snapshot = documents.of(doc);
            return snapshot && traceLenses(doc, snapshot);
          },
        },
      ),
    ];
  }

  private commands() {
    const command = (
      name: string,
      action: (editor: TextEditor, snapshot: Snapshot) => unknown,
    ) =>
      commands.registerCommand("spook." + name, () => {
        const editor = window.activeTextEditor;
        const snapshot = editor && this.documents.of(editor.document);
        if (snapshot && editor) return action(editor, snapshot);
      });
    return [
      command("previousTraceStep", (editor, snapshot) =>
        this.select(editor, snapshot, Math.max(0, snapshot.index - 1)),
      ),
      command("nextTraceStep", (editor, snapshot) => {
        const { steps, index } = snapshot;
        const next = Math.min(steps.length - 1, index + 1);
        this.select(editor, snapshot, Math.max(0, next));
      }),
      command("previousRunIssue", (editor, snapshot) =>
        this.jumpToIssue(editor, snapshot, -1),
      ),
      command("nextRunIssue", (editor, snapshot) =>
        this.jumpToIssue(editor, snapshot, 1),
      ),
      command("traceVariables", (editor, snapshot) =>
        this.showVariables(editor, snapshot),
      ),
      command("traceSteps", (editor, snapshot) =>
        this.pickStep(editor, snapshot),
      ),
      command("linkedRuns", (editor, snapshot) =>
        this.followRun(editor, snapshot),
      ),
      command("compareRuns", (editor, snapshot) =>
        this.compareWithAnother(editor, snapshot),
      ),
      command("compareTrace", (editor, snapshot) =>
        this.navigate(editor, snapshot),
      ),
      command("openTraceStep", (editor, snapshot) =>
        this.navigate(editor, snapshot, snapshot.steps[snapshot.index]?.path),
      ),
      // From the hover with the step it is about, or for the selected step.
      commands.registerCommand(
        "spook.showFullError",
        (uri?: unknown, index?: unknown, generation?: unknown) => {
          const editor = window.activeTextEditor;
          const snapshot = editor && this.documents.of(editor.document);
          if (!editor || !snapshot) return;
          if (typeof uri !== "string") return this.tellError(editor, snapshot);
          if (
            uri === editor.document.uri.toString() &&
            snapshot.generation === generation
          )
            return this.tellError(editor, snapshot, Number(index));
        },
      ),
      // Not contributed: CodeLenses pass the document and step they belong to.
      commands.registerCommand(
        "spook.traceStepLens",
        (uri: string, index: number, action: LensAction, generation: number) =>
          this.runLens(uri, index, action, generation),
      ),
    ];
  }

  private select(
    editor: TextEditor,
    snapshot: Snapshot,
    index: number,
    jump = true,
  ) {
    const { steps, ranges } = snapshot;
    const step = steps[index];
    const sentence = runSentence(snapshot, lineOf(editor.document, snapshot));
    snapshot.index = index;
    this.paint(editor, snapshot);

    const span = step && ranges.get(step.path);
    const range = span && rangeOf(editor.document, span);
    editor.setDecorations(
      this.focus,
      range ? [editor.document.lineAt(range.start).range] : [],
    );
    if (range && jump) {
      editor.selection = new Selection(range.start, range.start);
      editor.revealRange(range, TextEditorRevealType.InCenterIfOutsideViewport);
    }

    const said = traceStatus(snapshot, sentence, !!range);
    this.status.text = said.text;
    this.status.tooltip = said.tooltip;
    this.status.accessibilityInformation = said.accessibilityInformation;
    this.status.show();
  }

  private activate(editor?: TextEditor) {
    const snapshot = editor && this.documents.of(editor.document);
    if (snapshot) this.select(editor, snapshot, snapshot.index, false);
    else this.status.hide();
  }

  private jumpToIssue(
    editor: TextEditor,
    snapshot: Snapshot,
    direction: -1 | 1,
  ) {
    const { steps, index } = snapshot;
    // Visit order matters. Repeats can fail more than once at the same path.
    for (
      let i = index + direction;
      i >= 0 && i < steps.length;
      i += direction
    ) {
      if (isIssue(steps[i])) return this.select(editor, snapshot, i);
    }
    inform(noIssueText(steps, direction));
  }

  private isOnScreen(editor: TextEditor, snapshot: Snapshot) {
    return (
      window.activeTextEditor === editor &&
      !editor.document.isClosed &&
      this.documents.of(editor.document) === snapshot
    );
  }

  // The run as Home Assistant has it now, for this one time. Nothing of it stays
  // behind. Without a value when it could not be read, and nothing at all when
  // another run or another home is on screen by then.
  private async readAgain(
    editor: TextEditor,
    snapshot: Snapshot,
    elsewhere: string,
  ): Promise<{ value: unknown } | undefined> {
    const { home, domain, key, run } = snapshot;
    const remote = this.actions.current(home);
    if (!remote || remote.home !== home) {
      inform(elsewhere);
      return;
    }
    // Without an answer the value is undefined, and the caller says so.
    const value = await remote.client
      .request("trace/get", { domain, item_id: key, run_id: run.id })
      .catch(() => undefined);
    if (
      remote === this.actions.current(home) &&
      this.isOnScreen(editor, snapshot)
    )
      return { value };
  }

  private async tellError(
    editor: TextEditor,
    snapshot: Snapshot,
    index = snapshot.index,
  ) {
    const selected = snapshot.steps[index];
    const step = selected?.failed ? selected : fatalStep(snapshot.steps);
    const read = await this.readAgain(
      editor,
      snapshot,
      t("Connect to the original home to see the full error."),
    );
    if (!read) return;
    if (!read.value) return inform(goneText());
    const error = fullError(read.value, step);
    if (error) return showFullError(error);
    inform(t("Home Assistant recorded no error for this run."));
  }

  private async showVariables(editor: TextEditor, snapshot: Snapshot) {
    const { steps, index } = snapshot;
    const step = steps[index];
    if (!step)
      return window.showInformationMessage(
        t("Home Assistant recorded no steps for this run."),
      );
    const read = await this.readAgain(
      editor,
      snapshot,
      t("Connect to the original home to inspect recorded variables."),
    );
    // Another step can be selected by now.
    if (!read || steps[snapshot.index] !== step) return;
    if (!read.value) return inform(goneText());

    const changes = stepChanges(read.value, snapshot, step);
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
        t("Recorded changes · Step {0}", index + 1) +
        " · " +
        stepName(snapshot, step),
      placeHolder: t(
        "Only changes at this visit are shown. Text and payload contents stay hidden.",
      ),
      matchOnDescription: true,
    });
  }

  private async pickStep(editor: TextEditor, snapshot: Snapshot) {
    const { steps, run } = snapshot;
    if (!steps.length)
      return inform(t("Home Assistant recorded no steps for this run."));
    const pick = await window.showQuickPick(stepChoices(snapshot), {
      title: t("Recorded steps") + " · " + t(run.outcome),
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (pick && window.activeTextEditor === editor)
      this.select(editor, snapshot, pick.index);
  }

  private async compareWithAnother(editor: TextEditor, snapshot: Snapshot) {
    const { choose, current } = this.actions;
    const { home, run } = snapshot;
    try {
      const remote = current(home);
      const other = await choose(editor.document, snapshot, run);
      if (
        other &&
        remote?.home === home &&
        remote === current(home) &&
        this.isOnScreen(editor, snapshot)
      )
        await this.compare(snapshot, other);
    } catch (error) {
      void window.showErrorMessage(
        messageOf(error, t("Could not compare recorded runs.")),
      );
    }
  }

  private async followRun(editor: TextEditor, snapshot: Snapshot) {
    const step = snapshot.steps[snapshot.index];
    try {
      await this.actions.follow(editor.document, snapshot, step);
    } catch (error) {
      showFailure(error, t("Could not follow this run."));
    }
  }

  // A lens is about the snapshot it was made for, and only that one.
  private async runLens(
    uri: string,
    index: number,
    action: LensAction,
    generation: number,
  ) {
    const editor = window.activeTextEditor;
    const snapshot = this.documents.snapshots.get(uri);
    if (
      !editor ||
      !snapshot ||
      snapshot.generation !== generation ||
      editor.document.uri.toString() !== uri ||
      !snapshot.steps[index]
    )
      return;
    if (action === "explain" && !workspace.isTrusted) return;

    const step = snapshot.steps[index];
    this.select(editor, snapshot, index);
    switch (action) {
      case "explain":
        return commands.executeCommand("spook.askCopilot", editor.document.uri);
      case "error":
        return this.tellError(editor, snapshot, index);
      case "source":
        return this.navigate(editor, snapshot, step.path);
      case "follow":
        return this.followCall(editor, snapshot, step);
    }
  }

  private async followCall(editor: TextEditor, snapshot: Snapshot, step: Step) {
    try {
      await this.actions.follow(editor.document, snapshot, step, true);
    } catch (error) {
      showFailure(error, t("Could not follow this call."));
    }
  }
}

function stepChoices(snapshot: Snapshot) {
  const { steps, run, ranges } = snapshot;
  return steps.map((step, index) => ({
    label: index + 1 + ". " + stepIcon(step) + stepName(snapshot, step),
    description: stepOutcome(step) + " · " + elapsed(step, run),
    detail: [
      step.path,
      !ranges.has(step.path) && t("No source"),
      errorHere(snapshot, step),
      step.child
        ? t("Show Linked Runs to follow this call")
        : detailLabel(step.detail),
    ]
      .filter(Boolean)
      .join(" · "),
    index,
  }));
}

// Which step a visit of a run is. Tells when it is not one of them, or could be
// several.
function visitIndex(steps: Step[], visit: RecordedVisit) {
  const found = [...steps.entries()].filter(
    ([, { path, time }]) => path === visit.path && time === visit.time,
  );
  if (found.length > 1) {
    inform(
      t(
        "Multiple visits share this step and timestamp. Open the run directly to review them.",
      ),
    );
    return;
  }
  if (found.length) return found[0][0];
  inform(t("This run changed. The matching visit is no longer available."));
  return initialStep(steps);
}

export function registerTraceViewer(
  context: ExtensionContext,
  actions: TraceActions,
) {
  const viewer = new TraceViewer(context, actions);
  return {
    show: (recording: Recording, visit?: RecordedVisit) =>
      viewer.show(recording, visit),
    snapshot: (uri: Uri) => viewer.snapshot(uri),
  };
}
