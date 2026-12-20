import {
  CodeLens,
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
} from "vscode";
import { accessible } from "../accessibility.ts";
import {
  registerTraceNavigation,
  type MatchesDraft,
  type ReopenDraft,
} from "./trace-navigation.ts";
import type { Remote } from "../../connection/session.ts";
import { scenarioOptions, scenarioYaml } from "./scenario.ts";
import { stepChanges } from "./step-changes.ts";
import type { RecordedInputs } from "./input-diff.ts";
import { registerRunDiff } from "./run-diff.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import type { traceRanges } from "./trace-paths.ts";
import {
  initialStep,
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
  text: string;
  run: Run;
  steps: Step[];
  ranges: ReturnType<typeof traceRanges>;
  labels: ReadonlyMap<string, string>;
};

type Snapshot = Recording & { index: number };

function elapsed(step: Step, run: Run) {
  return "+" + Math.max(0, step.time - run.start).toLocaleString() + " ms";
}

function stepName(recording: Recording, step: Step) {
  return recording.labels.get(step.path) ?? step.path;
}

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
  current: () => Remote | undefined = () => undefined,
) {
  const compare = registerRunDiff(context);
  const snapshots = new Map<string, Snapshot>();
  const navigate = registerTraceNavigation(context, snapshots, reopen, matches);
  const marks = window.createTextEditorDecorationType({});
  const focus = window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new ThemeColor("editor.findMatchHighlightBackground"),
  });
  const status = window.createStatusBarItem(StatusBarAlignment.Right, 51);
  status.name = "Spook recorded run";
  status.command = "spook.traceSteps";

  function paint(editor: TextEditor, snapshot: Snapshot) {
    const { steps, ranges, run } = snapshot;
    const lines = new Map<number, Step[]>();
    for (const step of steps) {
      const span = ranges.get(step.path);
      if (!span) continue;
      const line = editor.document.positionAt(span.start).line;
      const visits = lines.get(line) ?? [];
      visits.push(step);
      lines.set(line, visits);
    }
    const annotations: DecorationOptions[] = [];
    for (const [line, visits] of lines) {
      const selected = steps[snapshot.index];
      const step = visits.includes(selected) ? selected : visits.at(-1)!;
      const count = visits.length > 1 ? " ×" + visits.length : "";
      annotations.push({
        range: editor.document.lineAt(line).range,
        hoverMessage: cardMarkdown({
          kind: "history",
          title: step.outcome + " · " + stepName(snapshot, step),
          value: elapsed(step, run),
          id: step.path,
          description: step.detail,
          location: new Date(step.time).toLocaleString(),
        }),
        renderOptions: {
          after: {
            contentText: step.outcome + count,
            margin: "0 0 0 2em",
            color: new ThemeColor(
              step.failed ? "editorError.foreground" : "descriptionForeground",
            ),
          },
        },
      });
    }
    editor.setDecorations(marks, annotations);
  }

  function select(
    editor: TextEditor,
    snapshot: Snapshot,
    index: number,
    jump = true,
  ) {
    const { steps, ranges, run } = snapshot;
    const step = steps[index];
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
      run.outcome +
      (step
        ? " · " +
          (index + 1) +
          "/" +
          steps.length +
          " · " +
          step.outcome +
          (range ? "" : " · No source")
        : " · No steps");
    status.accessibilityInformation = accessible(
      "Recorded run",
      run.outcome,
      step ? `Step ${index + 1} of ${steps.length}` : "No recorded steps",
      step?.outcome,
      step && !range && "Source unavailable",
      step && "Browse recorded steps",
    );
    status.tooltip = [
      new Date(run.start).toLocaleString(),
      step && stepName(snapshot, step),
      step?.path,
      step?.detail,
      "Browse recorded steps",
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
    const where = direction === 1 ? "later" : "earlier";
    void window.showInformationMessage(
      !steps.length
        ? "Home Assistant recorded no steps for this run."
        : steps.some(issue)
          ? "No " + where + " failed steps or unmet conditions in this run."
          : "This run has no recorded failures or unmet conditions.",
    );
  }

  // One lens per line and kind: a repeat can visit the same step many times.
  function lenses(doc: TextEditor["document"], snapshot: Snapshot) {
    const uri = doc.uri.toString();
    const titles = {
      follow: "$(call-outgoing) Follow called run",
      failure: "$(error) Failed here · Open in draft",
      condition: "Condition not met · Open in draft",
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
      if (step.failed) record(line, "failure", index);
      else if (step.outcome === "Not passed") record(line, "condition", index);
    });
    return Array.from(
      found.values(),
      ({ line, kind, index, visits }) =>
        new CodeLens(doc.lineAt(line).range, {
          title: titles[kind] + (visits > 1 ? " ×" + visits : ""),
          command: "spook.traceStepLens",
          arguments: [uri, index, kind === "follow" ? "follow" : "source"],
        }),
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
    marks,
    focus,
    status,
    workspace.registerTextDocumentContentProvider("spook-trace", {
      provideTextDocumentContent(uri) {
        return snapshots.get(uri.toString())?.text;
      },
    }),
    workspace.onDidCloseTextDocument((doc) => {
      snapshots.delete(doc.uri.toString());
    }),
    window.onDidChangeActiveTextEditor(activate),
    command("previousTraceStep", (editor, s) =>
      select(editor, s, Math.max(0, s.index - 1)),
    ),
    command("nextTraceStep", (editor, s) =>
      select(editor, s, Math.max(0, Math.min(s.steps.length - 1, s.index + 1))),
    ),
    command("previousRunIssue", (editor, s) => jumpToIssue(editor, s, -1)),
    command("nextRunIssue", (editor, s) => jumpToIssue(editor, s, 1)),
    command("makeScenario", async (editor, s) => {
      const options = scenarioOptions(s);
      if (!options) {
        void window.showInformationMessage(
          "Choose an automation run with one recorded trigger and a unique, enabled trigger ID.",
        );
        return;
      }
      const choice = await window.showQuickPick(
        [
          ...options.actions.map((action) => ({ label: action, action })),
          { label: "No actions", action: null },
        ],
        {
          title: "Scenario draft · " + s.id + " · Trigger " + options.trigger,
          placeHolder:
            "What should happen? Only identifiers will be copied into an untitled YAML file.",
        },
      );
      const valid = () =>
        window.activeTextEditor === editor &&
        !editor.document.isClosed &&
        snapshots.get(editor.document.uri.toString()) === s;
      if (!choice || !valid()) return;
      const content = scenarioYaml(s, choice.action);
      if (!content) return;
      const draft = await workspace.openTextDocument({
        language: "yaml",
        content,
      });
      if (valid()) await window.showTextDocument(draft, { preview: false });
    }),
    command("traceVariables", async (editor, s) => {
      const step = s.steps[s.index];
      if (!step)
        return window.showInformationMessage(
          "Home Assistant recorded no steps for this run.",
        );
      const remote = current();
      if (!remote || remote.home !== s.home)
        return window.showInformationMessage(
          "Connect to the original home to inspect recorded variables.",
        );
      const value = await remote.client
        .request("trace/get", {
          domain: s.domain,
          item_id: s.key,
          run_id: s.run.id,
        })
        .catch(() => undefined);
      if (
        remote !== current() ||
        window.activeTextEditor !== editor ||
        editor.document.isClosed ||
        snapshots.get(editor.document.uri.toString()) !== s ||
        s.steps[s.index] !== step
      )
        return;
      const changes = stepChanges(value, s, step);
      if (!changes)
        return window.showInformationMessage(
          "This recorded visit is no longer available or cannot be uniquely identified.",
        );
      if (!changes.length)
        return window.showInformationMessage(
          "Home Assistant recorded no variable changes for this visit.",
        );
      await window.showQuickPick(changes, {
        title:
          "Recorded changes · Step " +
          (s.index + 1) +
          " · " +
          stepName(s, step),
        placeHolder:
          "Only changes at this visit are shown. Text and payload contents stay hidden.",
        matchOnDescription: true,
      });
    }),
    command("traceSteps", async (editor, s) => {
      if (!s.steps.length) {
        void window.showInformationMessage(
          "Home Assistant recorded no steps for this run.",
        );
        return;
      }
      const pick = await window.showQuickPick(
        s.steps.map((step, index) => ({
          label: index + 1 + ". " + stepIcon(step) + stepName(s, step),
          description: step.outcome + " · " + elapsed(step, s.run),
          detail: [
            step.path,
            !s.ranges.has(step.path) && "No source",
            step.child ? "Show Linked Runs to follow this call" : step.detail,
          ]
            .filter(Boolean)
            .join(" · "),
          index,
        })),
        {
          title: "Recorded steps · " + s.run.outcome,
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
        provideCodeLenses(doc) {
          const snapshot = snapshots.get(doc.uri.toString());
          return snapshot && lenses(doc, snapshot);
        },
      },
    ),
    // Not contributed: CodeLenses pass the document and step they belong to.
    commands.registerCommand(
      "spook.traceStepLens",
      async (uri: string, index: number, action: "follow" | "source") => {
        const editor = window.activeTextEditor;
        const snapshot = snapshots.get(uri);
        if (
          !editor ||
          !snapshot ||
          editor.document.uri.toString() !== uri ||
          !snapshot.steps[index]
        )
          return;
        select(editor, snapshot, index);
        if (action === "source")
          return navigate(editor, snapshot, snapshot.steps[index].path);
        try {
          await follow(editor.document, snapshot, snapshot.steps[index], true);
        } catch (error) {
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : "Could not follow this call.",
          );
        }
      },
    ),
    command("linkedRuns", async (editor, s) => {
      try {
        await follow(editor.document, s, s.steps[s.index]);
      } catch (error) {
        void window.showErrorMessage(
          error instanceof Error ? error.message : "Could not follow this run.",
        );
      }
    }),
    command("compareRuns", async (editor, s) => {
      try {
        const remote = current();
        const other = await choose(editor.document, s, s.run);
        if (
          other &&
          remote &&
          remote === current() &&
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
            : "Could not compare recorded runs.",
        );
      }
    }),
    command("compareTrace", (editor, s) => navigate(editor, s)),
    command("openTraceStep", (editor, s) =>
      navigate(editor, s, s.steps[s.index]?.path),
    ),
  );

  return async function show(recording: Recording, visit?: RecordedVisit) {
    const { run, source, steps } = recording;
    let match = -1;
    if (visit) {
      for (const [index, step] of steps.entries()) {
        if (step.path !== visit.path || step.time !== visit.time) continue;
        if (match >= 0) {
          void window.showInformationMessage(
            "Multiple visits share this step and timestamp. Open the run directly to review them.",
          );
          return;
        }
        match = index;
      }
      if (match < 0)
        void window.showInformationMessage(
          "This run changed. The matching visit is no longer available.",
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
    const stamp = new Date(run.start).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      fractionalSecondDigits: 3,
    });
    const uri =
      previous?.uri ??
      Uri.from({
        scheme: "spook-trace",
        authority: crypto.randomUUID(),
        path: source.path.replace(/\.yaml$/, " · Run " + stamp + ".yaml"),
      });
    const snapshot = {
      ...recording,
      index: match >= 0 ? match : initialStep(steps),
    };
    snapshots.set(uri.toString(), snapshot);
    try {
      const doc = await workspace.openTextDocument(uri);
      const editor = await window.showTextDocument(doc, { preview: false });
      select(editor, snapshot, snapshot.index);
    } catch (error) {
      snapshots.delete(uri.toString());
      throw error;
    }
  };
}
