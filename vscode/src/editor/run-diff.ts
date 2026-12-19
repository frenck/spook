import {
  commands,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { comparisonText } from "./trace-comparison.ts";
import { runTimestamp } from "./trace-data.ts";
import type { Recording } from "./trace-viewer.ts";

function label({ run }: Recording) {
  return runTimestamp(run) + " · " + run.outcome;
}

export function registerRunDiff(context: ExtensionContext) {
  const documents = new Map<string, string>();
  context.subscriptions.push(
    workspace.registerTextDocumentContentProvider("spook-run-diff", {
      provideTextDocumentContent(uri) {
        return documents.get(uri.toString());
      },
    }),
    workspace.onDidCloseTextDocument((doc) => {
      documents.delete(doc.uri.toString());
    }),
  );

  function snapshot(recording: Recording, text: string) {
    const uri = Uri.from({
      scheme: "spook-run-diff",
      authority: crypto.randomUUID(),
      path: recording.source.path,
    });
    documents.set(uri.toString(), text);
    return uri;
  }

  return async function compare(a: Recording, b: Recording) {
    const [older, newer] = a.run.start <= b.run.start ? [a, b] : [b, a];
    const left = comparisonText(older.text, older.steps, older.ranges);
    const right = comparisonText(newer.text, newer.steps, newer.ranges);
    if (left === right) {
      void window.showInformationMessage(
        "No differences in the recorded YAML or step results. " +
          label(older) +
          " ↔ " +
          label(newer),
      );
      return;
    }
    const original = snapshot(older, left);
    const modified = snapshot(newer, right);
    try {
      await commands.executeCommand(
        "vscode.diff",
        original,
        modified,
        label(older) + " ↔ " + label(newer),
        { preview: false },
      );
    } catch (error) {
      documents.delete(original.toString());
      documents.delete(modified.toString());
      throw error;
    }
  };
}
