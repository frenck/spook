import {
  commands,
  languages,
  Range,
  Selection,
  type TextEditor,
  TextEditorRevealType,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import type { EditorClient } from "../../protocol/client.ts";
import type { Draft } from "../drafts/draft.ts";
import { inspectionIndex } from "./inspection.ts";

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
  const index = inspectionIndex(doc, saved, draft.kind);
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
      const span = index.rangeFor(event.path);
      if (!span) {
        window.setStatusBarMessage(
          "$(info) " + t("No matching item in this draft"),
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
          if (
            !activeSession() ||
            doc.isClosed ||
            doc.version !== version ||
            draft.revision !== revision
          )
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
  function selected(active: TextEditor, offset?: number) {
    return index.pathAt(offset ?? doc.offsetAt(active.selection.start));
  }
  async function reveal() {
    const active = window.activeTextEditor;
    if (
      !activeSession() ||
      active?.document !== doc ||
      draft.revision !== revision
    )
      return;
    const path = selected(active);
    if (!path.length) {
      window.setStatusBarMessage(
        "$(info) " + t("Select an item that matches the saved configuration"),
        3500,
      );
      return;
    }
    clearTimeout(restore);
    clearTimeout(timer);
    previous = JSON.stringify(path);
    try {
      await client.request("spook/editor/point", {
        ...fields,
        path,
        reveal: true,
      });
    } catch {
      if (activeSession())
        void window.showWarningMessage(
          t(
            "Could not reach the paired browser. Open Inspect in Home Assistant again.",
          ),
        );
    }
  }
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
      const path = active ? selected(active, hover) : [];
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
  const canReveal = client.result.capabilities.includes("editor.reveal");
  if (canReveal) {
    const changed = () =>
      void commands.executeCommand(
        "setContext",
        "spook.canReveal",
        window.activeTextEditor?.document === doc,
      );
    subscriptions.push(
      commands.registerCommand("spook.revealInspection", reveal),
      window.onDidChangeActiveTextEditor(changed),
    );
    changed();
  }
  follow();
  return () => {
    if (canReveal)
      void commands.executeCommand("setContext", "spook.canReveal", false);
    clearTimeout(timer);
    clearTimeout(restore);
    unsubscribe();
    for (const listener of subscriptions) listener.dispose();
  };
}
