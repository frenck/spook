import {
  commands,
  type ExtensionContext,
  languages,
  Location,
  Range,
  type TextDocument,
  type TextEditor,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { Recording, RunSource } from "./recording.ts";
import { draftSteps } from "./trace-paths.ts";

export type MatchesDraft = (doc: TextDocument, source: RunSource) => boolean;
export type ReopenDraft = (source: RunSource) => Promise<TextDocument>;

function openDraft(recording: Recording) {
  return workspace.textDocuments.find(
    (doc) => doc.uri.toString() === recording.source.toString(),
  );
}

const destinations = new WeakMap<
  Recording,
  {
    draft: TextDocument;
    version: number;
    spans: ReturnType<typeof draftSteps>;
  }
>();

function destination(recording: Recording, draft: TextDocument, path: string) {
  let cached = destinations.get(recording);
  if (!cached || cached.draft !== draft || cached.version !== draft.version) {
    cached = {
      draft,
      version: draft.version,
      spans: draftSteps(recording.text, draft.getText(), recording.domain, [
        ...recording.ranges.keys(),
      ]),
    };
    destinations.set(recording, cached);
  }
  const span = cached.spans.get(path);
  if (!span) return;
  return rangeOf(draft, span);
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
  matches: MatchesDraft,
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
          if (!draft || draft.isClosed || !path || !matches(draft, recording))
            return;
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
    const current = () =>
      editor === window.activeTextEditor &&
      !editor.document.isClosed &&
      recordings.get(editor.document.uri.toString()) === recording;
    if (!current()) return;
    try {
      const draft = openDraft(recording) ?? (await reopen(recording));
      if (!current() || draft.isClosed) return;
      if (
        draft.uri.toString() !== recording.source.toString() ||
        !matches(draft, recording)
      )
        throw new Error(
          t("Could not identify the original draft for this run."),
        );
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
          t("Spook: No exact match for this step. Comparing with the draft."),
          5000,
        );
      await commands.executeCommand(
        "vscode.diff",
        editor.document.uri,
        draft.uri,
        t("Recorded run ↔ Draft"),
      );
    } catch (error) {
      if (!current()) return;
      void window.showErrorMessage(
        messageOf(error, t("Could not open the original draft.")),
      );
    }
  };
}
