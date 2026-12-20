import {
  commands,
  Range,
  TabInputText,
  TabInputTextDiff,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
} from "vscode";
import { draftHomeLabels } from "../workspace/changes/model.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { displayName, homeHost } from "../../connection/home.ts";
import { parseDraft, type Draft } from "./draft.ts";
import type { LocalDraft } from "./restore.ts";

function draftLabel(entry: LocalDraft, files: DraftFiles) {
  if (entry.name) return entry.name;
  if (!entry.key.startsWith("new:")) return entry.ref.id;
  const fallback = "New " + entry.ref.kind;
  const name =
    entry.ref.id === entry.key ? fallback : displayName(entry.ref.id, fallback);
  const doc = workspace.textDocuments.find(({ uri }) => {
    const draft = files.lookup(uri);
    return (
      draft?.home === entry.home &&
      draft.kind === entry.ref.kind &&
      draft.key === entry.key
    );
  });
  if (!doc) return name;
  try {
    return displayName(parseDraft(doc.getText(), entry.ref.kind).alias, name);
  } catch {
    // Keep an incomplete draft discoverable under its original blueprint name.
    return name;
  }
}

export function draftRecovery(
  files: DraftFiles,
  stopInspection: (doc: TextDocument) => void,
) {
  async function pick(home?: string): Promise<void> {
    const missing: LocalDraft[] = [];
    const { found, unreadable } = await files.localChanges(
      new Map(),
      home,
      missing,
    );
    if (unreadable > missing.length)
      void window.showWarningMessage(
        "Some local drafts could not be read. Their recovery copies were left untouched.",
      );
    if (!found.length && !missing.length) {
      if (!unreadable)
        void window.showInformationMessage(
          "No local drafts in this workspace.",
        );
      return;
    }
    const labels = draftHomeLabels(found, missing);
    const selected = await window.showQuickPick(
      [...found, ...missing].map((entry) => ({
        label: draftLabel(entry, files),
        description: labels.get(entry.home)!,
        detail: [
          (entry.key.startsWith("new:") ? "New " : "") + entry.ref.kind,
          entry.name && !entry.key.startsWith("new:") && entry.ref.id,
          missing.includes(entry)
            ? "Missing recovery copy"
            : entry.dirty
              ? "Unsaved changes"
              : "Saved locally",
          entry.creationPending &&
            "Creation unconfirmed. Check Home Assistant before creating another copy.",
        ]
          .filter(Boolean)
          .join(" · "),
        entry,
      })),
      {
        title: home
          ? "Local Drafts · " + homeHost(home)
          : "Local Drafts in This Workspace",
        placeHolder: "Open a draft by name or home",
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!selected) return;
    if (missing.includes(selected.entry)) {
      const { entry, label } = selected;
      const forget = "Forget Recovery Entry";
      const choice = await window.showWarningMessage(
        `Missing recovery copy for “${label}” on ${selected.description}.`,
        {
          modal: true,
          detail: [
            "VS Code could not find this draft in secure storage. Retry to check again.",
            entry.key.startsWith("new:") &&
              "Creation is unconfirmed. Check Home Assistant before creating another copy.",
            "Forgetting this entry removes the local recovery link permanently. Nothing changes in Home Assistant.",
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
        "Retry",
        forget,
      );
      if (choice === "Retry") return pick(home);
      if (choice === forget && !(await files.forgetMissing(entry)))
        void window.showWarningMessage(
          "The recovery entry changed. Open Local Drafts again to review it.",
        );
      return;
    }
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
      draft.ref.id + " · " + homeHost(draft.home) + " · Original ↔ Draft",
    );
  }

  async function revertLocal(doc: TextDocument, draft: Draft) {
    if (draft.isNew) {
      const version = doc.version;
      const discard = await window.showWarningMessage(
        "Discard this new " + draft.kind + " and its local recovery copy?",
        {
          modal: true,
          detail:
            draft.revision === "creating"
              ? `Creation was not confirmed. Check ${homeHost(draft.home)} before creating another copy. Discarding only removes the local draft.`
              : `This removes the local draft for ${homeHost(draft.home)}.`,
        },
        "Discard",
      );
      if (
        discard !== "Discard" ||
        doc.isClosed ||
        doc.version !== version ||
        files.lookup(doc.uri) !== draft
      )
        return;
      // Stage only in the local provider. A cancelled close must leave the
      // confirmed text recoverable without a second save prompt.
      if (doc.isDirty && !(await doc.save())) return;
      if (
        doc.isClosed ||
        doc.isDirty ||
        doc.version !== version ||
        files.lookup(doc.uri) !== draft ||
        draft.text !== doc.getText()
      )
        return;
      const staged = draft.text;
      const uri = doc.uri.toString();
      const tabs = window.tabGroups.all
        .flatMap((group) => group.tabs)
        .filter(
          ({ input }) =>
            (input instanceof TabInputText && input.uri.toString() === uri) ||
            (input instanceof TabInputTextDiff &&
              input.modified.toString() === uri),
        );
      if (!tabs.length || !(await window.tabGroups.close(tabs, true))) return;

      // Closing the final tab can evict the file, or another editor can
      // reopen it while VS Code is handling the close.
      const current = files.lookup(doc.uri);
      if (
        doc.isDirty ||
        doc.version !== version ||
        draft.text !== staged ||
        (current && current !== draft)
      )
        return;
      stopInspection(doc);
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
          homeHost(draft.home) +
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
