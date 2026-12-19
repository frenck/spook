import {
  languages,
  Range,
  Selection,
  TextEditorRevealType,
  window,
  workspace,
  type TextEditor,
} from "vscode";
import type { EditorClient } from "../protocol/client.ts";
import type { Draft } from "./draft.ts";
import { inspectionPath, inspectionRange } from "./inspection.ts";

export async function selectionSession(
  client: EditorClient,
  session: string,
  editor: TextEditor,
  draft: Draft,
  saved: string,
  activeSession: () => boolean,
  end: () => void,
) {
  const { document: doc, viewColumn: column } = editor;
  const kind = draft.kind;
  const fields = { session, side: "editor" };
  const revision = draft.revision;
  const unsubscribe = await client.subscribe(
    "spook/editor/inspect",
    fields,
    (event) => {
      if (!activeSession() || !event || typeof event !== "object") return;
      if ("not_loaded" in event || draft.revision !== revision) {
        end();
        return;
      }
      if (
        !("path" in event) ||
        !Array.isArray(event.path) ||
        !event.path.length
      )
        return;
      const version = doc.version;
      const span = inspectionRange(doc.getText(), event.path, saved, kind);
      if (!span) {
        window.setStatusBarMessage(
          "$(info) No matching item in this draft",
          3000,
        );
        return;
      }
      void window
        .showTextDocument(doc, {
          viewColumn: column,
          preview: false,
        })
        .then((target) => {
          if (!activeSession() || doc.isClosed || doc.version !== version)
            return;
          const range = new Range(
            doc.positionAt(span.start),
            doc.positionAt(span.end),
          );
          target.selection = new Selection(range.start, range.end);
          target.revealRange(
            range,
            TextEditorRevealType.InCenterIfOutsideViewport,
          );
        });
    },
  );
  if (!activeSession() || doc.isClosed) {
    unsubscribe();
    return undefined;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previous = "";
  let restore: ReturnType<typeof setTimeout> | undefined;
  function follow(hover?: number) {
    clearTimeout(restore);
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!activeSession()) return;
      if (draft.revision !== revision) {
        end();
        return;
      }
      const active = window.visibleTextEditors.find((e) => e.document === doc);
      const path = active
        ? inspectionPath(
            doc.getText(),
            hover ?? doc.offsetAt(active.selection.start),
            saved,
            kind,
          )
        : [];
      // VS Code has no hover-ended event. Return to the caret after a peek.
      if (hover !== undefined) restore = setTimeout(() => follow(), 1800);
      const next = JSON.stringify(path);
      if (next === previous) return;
      previous = next;
      void client
        .request("spook/editor/point", { ...fields, path })
        .catch(() => {
          end();
        });
    }, 120);
  }
  const subscriptions = [
    window.onDidChangeTextEditorSelection((e) => {
      if (e.textEditor.document === doc) follow();
    }),
    workspace.onDidChangeTextDocument((e) => {
      if (e.document === doc) follow();
    }),
    workspace.onDidCloseTextDocument((closed) => {
      if (closed === doc) end();
    }),
    window.onDidChangeVisibleTextEditors(() => follow()),
    languages.registerHoverProvider(
      { scheme: "spook" },
      {
        provideHover(document, position) {
          if (document === doc) follow(doc.offsetAt(position));
          return undefined;
        },
      },
    ),
  ];
  follow();
  return () => {
    clearTimeout(timer);
    clearTimeout(restore);
    unsubscribe();
    for (const listener of subscriptions) listener.dispose();
  };
}
