import {
  commands,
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
import {
  registerTraceNavigation,
  type ReopenDraft,
} from "./trace-navigation.ts";
import { registerRunDiff } from "./run-diff.ts";
import { cardMarkdown } from "./hover-markdown.ts";
import type { traceRanges } from "./trace-paths.ts";
import type { Run, Step, RecordedVisit } from "./trace-data.ts";

export type RunSource = {
  home: string;
  domain: "automation" | "script";
  key: string;
  id: string;
  source: Uri;
};

export type Recording = RunSource & {
  text: string;
  run: Run;
  steps: Step[];
  ranges: ReturnType<typeof traceRanges>;
};

type Snapshot = Recording & { index: number };

function elapsed(step: Step, run: Run) {
  return "+" + Math.max(0, step.time - run.start).toLocaleString() + " ms";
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
  ) => Promise<void>,
) {
  const compare = registerRunDiff(context);
  const snapshots = new Map<string, Snapshot>();
  const navigate = registerTraceNavigation(context, snapshots, reopen);
  const marks = window.createTextEditorDecorationType({});
  const focus = window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new ThemeColor("editor.findMatchHighlightBackground"),
  });
  const status = window.createStatusBarItem(StatusBarAlignment.Right, 51);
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
          title: "Recorded · " + step.outcome,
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
    status.tooltip = [
      new Date(run.start).toLocaleString(),
      step?.path,
      step?.detail,
      "Browse recorded steps",
    ]
      .filter(Boolean)
      .join("\n");
    status.show();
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
    command("traceSteps", async (editor, s) => {
      if (!s.steps.length) {
        void window.showInformationMessage(
          "Home Assistant recorded no steps for this run.",
        );
        return;
      }
      const pick = await window.showQuickPick(
        s.steps.map((step, index) => ({
          label: index + 1 + ". " + step.outcome,
          description:
            elapsed(step, s.run) +
            " · " +
            step.path +
            (s.ranges.has(step.path) ? "" : " · No source"),
          detail: step.child
            ? "Show Linked Runs to follow this call"
            : step.detail,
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
        const other = await choose(editor.document, s, s.run);
        if (other) await compare(s, other);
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

  async function show(recording: Recording, visit?: RecordedVisit) {
    const { run, source, steps } = recording;
    const previous = workspace.textDocuments.find((doc) => {
      const saved = snapshots.get(doc.uri.toString());
      return (
        saved &&
        saved.source.toString() === source.toString() &&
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
    const match = visit
      ? steps.findIndex(
          (step) => step.path === visit.path && step.time === visit.time,
        )
      : -1;
    if (visit && match < 0)
      void window.showInformationMessage(
        "This run changed. The matching visit is no longer available.",
      );
    const snapshot = {
      ...recording,
      index: match >= 0 ? match : Math.max(0, steps.length - 1),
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
  }
  return {
    show,
    recordingFor: (uri: Uri): Recording | undefined =>
      snapshots.get(uri.toString()),
  };
}
