import {
  commands,
  Range,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
} from "vscode";
import type { DraftFiles } from "../workspace/draft-files.ts";
import type { Draft } from "./draft.ts";

export function draftRecovery(
  files: DraftFiles,
  stopInspection: (doc: TextDocument) => void,
) {
  async function pick() {
    const { found, unreadable } = await files.localChanges();
    if (unreadable)
      void window.showWarningMessage(
        "Some local drafts could not be read. Their recovery copies were left untouched.",
      );
    if (!found.length) {
      if (!unreadable)
        void window.showInformationMessage(
          "No local drafts in this workspace.",
        );
      return;
    }
    const selected = await window.showQuickPick(
      found.map((entry) => ({
        label: entry.ref.id,
        description: entry.home,
        detail:
          entry.ref.kind +
          " · " +
          (entry.dirty ? "Unsaved changes" : "Saved locally"),
        entry,
      })),
      {
        title: "Local Drafts in This Workspace",
        placeHolder: "Open a draft by name or home",
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!selected) return;
    const doc = await files.reopenLocal(selected.entry);
    await window.showTextDocument(doc, { preview: false });
  }

  function original(draft: Draft) {
    if (draft.original === undefined)
      throw new Error(
        "This older draft has no local original. Connect to its home to compare with the saved version.",
      );
    return draft.original;
  }

  async function compareOriginal(doc: TextDocument, draft: Draft) {
    const uri = files.originalComparison(doc.uri, original(draft));
    await commands.executeCommand(
      "vscode.diff",
      uri,
      doc.uri,
      draft.ref.id + " · " + draft.home + " · Original ↔ Draft",
    );
  }

  async function revertLocal(doc: TextDocument, draft: Draft) {
    if (draft.isNew) {
      const version = doc.version;
      const discard = await window.showWarningMessage(
        "Discard this new " + draft.kind + " and its local recovery copy?",
        { modal: true },
        "Discard",
      );
      if (!discard || doc.isClosed || doc.version !== version) return;
      if (doc.isDirty && !(await doc.save())) return;
      if (!doc.isDirty && doc.version === version)
        await files.discard(doc.uri, draft);
      return;
    }
    const text = original(draft);
    const version = doc.version;
    if (doc.getText() === text && !draft.snapshot) {
      window.setStatusBarMessage("Spook: No local changes", 2500);
      return;
    }
    const action = await window.showWarningMessage(
      "Revert local changes to " + draft.ref.id + "?",
      {
        modal: true,
        detail:
          "Restore the original text from " +
          draft.home +
          ". Home Assistant will not be changed.",
      },
      "Revert Local Changes",
      "Compare with Original",
    );
    if (!action) return;
    if (
      doc.isClosed ||
      doc.version !== version ||
      files.lookup(doc.uri) !== draft ||
      draft.original !== text
    )
      throw new Error("The draft changed. Review it again before reverting.");
    if (action === "Compare with Original") return compareOriginal(doc, draft);
    const edit = new WorkspaceEdit();
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
      text,
    );
    if (!(await workspace.applyEdit(edit)))
      throw new Error("Could not restore the original text.");
    stopInspection(doc);
    if (
      doc.isClosed ||
      doc.getText() !== text ||
      !(await doc.save()) ||
      doc.getText() !== text ||
      draft.snapshot
    )
      throw new Error(
        "The local draft changed or could not be saved. Review the current text.",
      );
  }
  return { pick, compareOriginal, revertLocal };
}
