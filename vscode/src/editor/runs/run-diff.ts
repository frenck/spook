import { t } from "../../i18n.ts";
import {
  commands,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { comparisonPair } from "./trace-comparison.ts";
import { runTimestamp } from "./trace-data.ts";
import type { Recording } from "./trace-viewer.ts";

function label({ clock, run }: Recording) {
  return runTimestamp(clock, run) + " · " + t(run.outcome);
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
    const [left, right] = comparisonPair(older, newer);
    if (left === right) {
      void window.showInformationMessage(
        t(
          "No differences in the recorded YAML, outcomes or available inputs.",
        ) +
          " " +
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
    } catch {
      documents.delete(original.toString());
      documents.delete(modified.toString());
      throw new Error(t("Could not open the recorded run comparison."));
    }
  };
}
