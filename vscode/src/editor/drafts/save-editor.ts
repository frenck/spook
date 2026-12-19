import {
  commands,
  Range,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { render, type Draft, type EditorAPI } from "./draft.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";

type Options = {
  api: EditorAPI;
  files: Pick<DraftFiles, "persist" | "comparison" | "lookup">;
  current: () => Remote | undefined;
  stopInspection: (doc: TextDocument) => void;
  refreshExplorer: () => void;
  paint: (doc: TextDocument) => void;
  rejected: (doc: TextDocument, draft: Draft) => Promise<unknown>;
};

export function draftEdits({
  api,
  files,
  current,
  stopInspection,
  refreshExplorer,
  paint,
  rejected,
}: Options) {
  const { persist, comparison, lookup } = files;
  async function compare(doc: TextDocument, draft: Draft) {
    const item = await draft.remote(api);
    const uri = comparison(doc.uri, item);
    await commands.executeCommand(
      "vscode.diff",
      uri,
      doc.uri,
      `${draft.ref.id} · ${draft.home} · Saved ↔ Draft`,
    );
  }

  async function reload(doc: TextDocument, draft: Draft) {
    const version = doc.version;
    const item = await draft.remote(api);
    const choice = await window.showWarningMessage(
      `Replace the draft of ${draft.ref.id} with the saved ${draft.kind} from ${draft.home}?`,
      { modal: true, detail: "Local changes will be discarded." },
      "Reload",
    );
    if (!choice) return;
    if (doc.isClosed || version !== doc.version)
      throw new Error("The draft changed. Reload cancelled.");
    const edit = new WorkspaceEdit();
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
      render(item.config),
    );
    if (!(await workspace.applyEdit(edit)))
      throw new Error("Could not replace the draft.");
    stopInspection(doc);
    draft.reset(item);
    await persist(doc.uri, draft);
    if (!doc.isClosed) await doc.save();
  }

  async function save(doc: TextDocument, draft: Draft, expected?: string) {
    if (expected !== undefined && expected !== doc.getText())
      throw new Error(
        "The draft changed during rename. Review the local edits before saving.",
      );
    if (doc.isDirty && !(await doc.save()))
      throw new Error("Could not stage this draft locally.");
    if (
      doc.isClosed ||
      doc.isDirty ||
      doc.getText() !== draft.text ||
      (expected !== undefined && expected !== draft.text)
    )
      throw new Error(
        "The draft changed. Save again to publish the latest edit.",
      );
    if (!draft.snapshot) {
      window.setStatusBarMessage("Spook: No local changes", 2500);
      return;
    }
    const submitted = doc.getText();
    const remote = current();
    const version = doc.version;
    let result;
    try {
      result = await draft.publish(api, submitted);
    } catch (error) {
      // Only a definitive rejection warrants a read-only follow-up. Never retry
      // the write or diagnose a newer buffer as the rejected draft.
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "invalid_config" &&
        remote &&
        remote === current() &&
        remote.client.result.capabilities.includes("editor.validate") &&
        !doc.isClosed &&
        version === doc.version &&
        lookup(doc.uri) === draft
      ))
        throw error;
      try {
        await rejected(doc, draft);
      } catch {
        throw error;
      }
      return;
    }
    refreshExplorer();
    stopInspection(doc);
    // A closed editor may already have been reopened with a newer local draft.
    if (!doc.isClosed) {
      paint(doc);
      try {
        await persist(doc.uri, draft);
      } catch {
        void window.showWarningMessage(
          "Saved to Home Assistant, but the local recovery copy could not be updated.",
        );
      }
    }
    if (!result.loaded)
      void window.showWarningMessage(
        `Saved, but reload was not confirmed. ${result.load_error ?? ""}`,
      );
    else
      window.setStatusBarMessage(
        `$(check) Saved ${draft.ref.id} on ${new URL(draft.home).host}${draft.text !== submitted || doc.getText() !== submitted ? " · Newer edits remain local" : ""}`,
        4000,
      );
  }

  return { compare, reload, save };
}
