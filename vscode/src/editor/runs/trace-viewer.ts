import {
  commands,
  EventEmitter,
  type ExtensionContext,
  languages,
  Range,
  Selection,
  StatusBarAlignment,
  type TextEditor,
  TextEditorRevealType,
  ThemeColor,
  Uri,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { accessible } from "../accessibility.ts";
import { homeFormat } from "../home-time.ts";
import { showFailure } from "../open-update.ts";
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
  runTimestamp,
  type Step,
} from "./trace-data.ts";
import { traceLenses } from "./trace-lenses.ts";
import { traceMarks } from "./trace-marks.ts";
import {
  type MatchesDraft,
  registerTraceNavigation,
  type ReopenDraft,
} from "./trace-navigation.ts";

function stepIcon(step: Step) {
  if (step.failed) return "$(error) ";
  return step.child ? "$(call-outgoing) " : "";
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
  const paint = traceMarks(context);
  const focus = window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new ThemeColor("editor.findMatchHighlightBackground"),
  });
  const status = window.createStatusBarItem(StatusBarAlignment.Right, 51);
  status.name = t("Spook recorded run");
  status.command = "spook.traceSteps";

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
    paint(editor, snapshot);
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

  const onScreen = (editor: TextEditor, s: Snapshot) =>
    window.activeTextEditor === editor &&
    !editor.document.isClosed &&
    snapshots.get(editor.document.uri.toString()) === s;

  // The run as Home Assistant has it now, for this one time. Nothing of it stays
  // behind. Without a value when it could not be read, and nothing at all when
  // there is nobody left to tell it to.
  async function readAgain(
    editor: TextEditor,
    s: Snapshot,
    elsewhere: string,
  ): Promise<{ value: unknown } | undefined> {
    const remote = current(s.home);
    if (!remote || remote.home !== s.home) {
      void window.showInformationMessage(elsewhere);
      return;
    }
    const value = await remote.client
      .request("trace/get", {
        domain: s.domain,
        item_id: s.key,
        run_id: s.run.id,
      })
      .catch(() => undefined);
    if (remote === current(s.home) && onScreen(editor, s)) return { value };
  }

  function tellGone() {
    void window.showInformationMessage(
      t(
        "Could not load this run. Home Assistant may have removed it from history.",
      ),
    );
  }

  async function tellError(editor: TextEditor, s: Snapshot, index?: number) {
    const selected = s.steps[index ?? s.index];
    const step = selected?.failed ? selected : fatalStep(s.steps);
    const read = await readAgain(
      editor,
      s,
      t("Connect to the original home to see the full error."),
    );
    if (!read) return;
    if (!read.value) return tellGone();
    const error = fullError(read.value, step);
    if (error) return showFullError(error);
    void window.showInformationMessage(
      t("Home Assistant recorded no error for this run."),
    );
  }

  async function showVariables(editor: TextEditor, s: Snapshot) {
    const step = s.steps[s.index];
    if (!step)
      return window.showInformationMessage(
        t("Home Assistant recorded no steps for this run."),
      );
    const read = await readAgain(
      editor,
      s,
      t("Connect to the original home to inspect recorded variables."),
    );
    if (!read || s.steps[s.index] !== step) return;
    if (!read.value) return tellGone();
    const changes = stepChanges(read.value, s, step);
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
  }

  async function pickStep(editor: TextEditor, s: Snapshot) {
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
  }

  async function compareWithAnother(editor: TextEditor, s: Snapshot) {
    try {
      const remote = current(s.home);
      const other = await choose(editor.document, s, s.run);
      if (
        other &&
        remote &&
        remote === current(s.home) &&
        remote.home === s.home &&
        onScreen(editor, s)
      )
        await compare(s, other);
    } catch (error) {
      void window.showErrorMessage(
        error instanceof Error
          ? error.message
          : t("Could not compare recorded runs."),
      );
    }
  }

  async function openLens(
    uri: string,
    index: number,
    action: "follow" | "source" | "explain" | "error",
    expected: number,
  ) {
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
      return commands.executeCommand("spook.askCopilot", editor.document.uri);
    if (action === "error") return tellError(editor, snapshot, index);
    if (action === "source")
      return navigate(editor, snapshot, snapshot.steps[index].path);
    try {
      await follow(editor.document, snapshot, snapshot.steps[index], true);
    } catch (error) {
      showFailure(error, t("Could not follow this call."));
    }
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
    command("traceVariables", showVariables),
    command("traceSteps", pickStep),
    languages.registerCodeLensProvider(
      { scheme: "spook-trace" },
      {
        onDidChangeCodeLenses: lensesChanged.event,
        provideCodeLenses(doc) {
          const snapshot = snapshots.get(doc.uri.toString());
          return snapshot && traceLenses(doc, snapshot);
        },
      },
    ),
    // Not contributed: CodeLenses pass the document and step they belong to.
    commands.registerCommand("spook.traceStepLens", openLens),
    command("linkedRuns", async (editor, s) => {
      try {
        await follow(editor.document, s, s.steps[s.index]);
      } catch (error) {
        showFailure(error, t("Could not follow this run."));
      }
    }),
    command("compareRuns", compareWithAnother),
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
