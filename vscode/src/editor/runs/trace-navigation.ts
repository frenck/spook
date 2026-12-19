import {
  commands,
  languages,
  Location,
  Range,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
  type TextEditor,
} from "vscode";
import { draftStep } from "./trace-paths.ts";
import type { Recording, RunSource } from "./trace-viewer.ts";

export type ReopenDraft = (source: RunSource) => Promise<TextDocument>;

function openDraft(recording: Recording) {
  return workspace.textDocuments.find(
    (doc) => doc.uri.toString() === recording.source.toString(),
  );
}

function destination(recording: Recording, draft: TextDocument, path: string) {
  const span = draftStep(
    recording.text,
    draft.getText(),
    recording.domain,
    path,
  );
  if (!span) return;
  return new Range(draft.positionAt(span.start), draft.positionAt(span.end));
}

function pathAt(recording: Recording, offset: number) {
  let best: string | undefined;
  let length = Infinity;
  for (const [path, { start, end }] of recording.ranges) {
    if (start <= offset && offset < end && end - start < length) {
      best = path;
      length = end - start;
    }
  }
  return best;
}

export function registerTraceNavigation(
  context: ExtensionContext,
  recordings: ReadonlyMap<string, Recording>,
  reopen: ReopenDraft,
) {
  // Definition requests also run on hover. Only explicit commands reopen a draft.
  context.subscriptions.push(
    languages.registerDefinitionProvider(
      { scheme: "spook-trace" },
      {
        provideDefinition(doc, position) {
          const recording = recordings.get(doc.uri.toString());
          if (!recording) return;
          const draft = openDraft(recording);
          const path = pathAt(recording, doc.offsetAt(position));
          if (!draft || !path) return;
          const range = destination(recording, draft, path);
          if (range) return new Location(draft.uri, range.start);
        },
      },
    ),
  );

  return async function navigate(
    editor: TextEditor,
    recording: Recording,
    path?: string,
  ) {
    try {
      const draft = openDraft(recording) ?? (await reopen(recording));
      if (editor !== window.activeTextEditor || draft.isClosed) return;
      const range = path && destination(recording, draft, path);
      if (range) {
        await window.showTextDocument(draft, {
          preview: false,
          selection: new Range(range.start, range.start),
        });
        return;
      }
      if (path)
        window.setStatusBarMessage(
          "Spook: No exact match for this step. Comparing with the draft.",
          5000,
        );
      await commands.executeCommand(
        "vscode.diff",
        editor.document.uri,
        draft.uri,
        "Recorded run ↔ Draft",
      );
    } catch (error) {
      void window.showErrorMessage(
        error instanceof Error
          ? error.message
          : "Could not open the original draft.",
      );
    }
  };
}
