import { t } from "../../i18n.ts";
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
import { draftHomeLabels, editedText } from "../workspace/changes/model.ts";
import type { HomeData } from "../home/home-data.ts";
import type { SummaryAbove } from "../summary/above.ts";
import { fromTheTop } from "../summary/top.ts";
import { nameField } from "../workspace/changes/title.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { displayName } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import { parseDraft, type Draft } from "./draft.ts";
import type { LocalDraft } from "./restore.ts";
import { stage } from "./stage.ts";

function draftLabel(entry: LocalDraft, files: DraftFiles) {
  if (entry.name) return entry.name;
  if (!entry.key.startsWith("new:")) return entry.ref.id;
  const fallback = t("New {0}", t(entry.ref.kind));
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
    return displayName(
      parseDraft(doc.getText(), entry.ref.kind)[nameField(entry.ref.kind)],
      name,
    );
  } catch {
    // Keep an incomplete draft discoverable under its original blueprint name.
    return name;
  }
}

export function draftRecovery(
  files: DraftFiles,
  stopInspection: (doc: TextDocument) => void,
  summary: SummaryAbove,
  dataFor: (doc: TextDocument) => HomeData | undefined,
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
        t(
          "Some local drafts could not be read. Their recovery copies were left untouched.",
        ),
      );
    if (!found.length && !missing.length) {
      if (!unreadable)
        void window.showInformationMessage(
          t("No local drafts in this workspace."),
        );
      return;
    }
    const labels = draftHomeLabels(found, missing);
    const selected = await window.showQuickPick(
      [...found, ...missing].map((entry) => ({
        label: draftLabel(entry, files),
        description: labels.get(entry.home)!,
        detail: [
          entry.key.startsWith("new:")
            ? t("New {0}", t(entry.ref.kind))
            : t(entry.ref.kind),
          entry.name && !entry.key.startsWith("new:") && entry.ref.id,
          missing.includes(entry)
            ? t("Missing recovery copy")
            : entry.dirty
              ? t("Unsaved changes")
              : t("Kept as a draft"),
          editedText(entry),
          entry.creationPending &&
            t(
              "Creation unconfirmed. Check Home Assistant before creating another copy.",
            ),
        ]
          .filter(Boolean)
          .join(" · "),
        entry,
      })),
      {
        title: home
          ? t("Local Drafts") + " · " + homeName(home)
          : t("Local Drafts in This Workspace"),
        placeHolder: t("Open a draft by name or home"),
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!selected) return;
    if (missing.includes(selected.entry)) {
      const { entry, label } = selected;
      const forget = { title: t("Forget Recovery Entry"), id: "forget" };
      const choice = await window.showWarningMessage(
        t(
          "Missing recovery copy for “{0}” on {1}.",
          label,
          selected.description,
        ),
        {
          modal: true,
          detail: [
            t(
              "VS Code could not find this draft in secure storage. Retry to check again.",
            ),
            entry.key.startsWith("new:") &&
              t(
                "Creation is unconfirmed. Check Home Assistant before creating another copy.",
              ),
            t(
              "Forgetting this entry removes the local recovery link permanently. Nothing changes in Home Assistant.",
            ),
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
        { title: t("Retry"), id: "retry" },
        forget,
        // There is nothing to cancel. This only leaves the entry as it is.
        { title: t("Close"), id: "close", isCloseAffordance: true },
      );
      if (choice?.id === "retry") return pick(home);
      if (choice?.id === "forget" && !(await files.forgetMissing(entry)))
        void window.showWarningMessage(
          t(
            "The recovery entry changed. Open Local Drafts again to review it.",
          ),
        );
      return;
    }
    const doc = await files.reopenLocal(selected.entry);
    await window.showTextDocument(doc, { preview: false });
  }

  function original(draft: Draft) {
    if (draft.original === undefined)
      throw new Error(
        t(
          "This older draft has no local original. Connect to its home to compare with the saved version.",
        ),
      );
    return draft.original;
  }

  async function compareOriginal(doc: TextDocument, draft: Draft) {
    const before = original(draft);
    // What it does now is compared with what is saved, and that is not this.
    const show = await summary.prepare({
      before,
      after: doc.getText(),
      shape: { kind: draft.kind },
      home: () => dataFor(doc),
    });
    const uri = files.originalComparison(doc.uri, before);
    await commands.executeCommand(
      "vscode.diff",
      uri,
      doc.uri,
      draft.ref.id + " · " + homeName(draft.home) + " · Original ↔ Draft",
      fromTheTop(),
    );
    show(uri, doc.uri);
  }

  async function revertLocal(doc: TextDocument, draft: Draft) {
    if (draft.isNew) {
      const version = doc.version;
      const discard = await window.showWarningMessage(
        t("Discard this new {0} and its local recovery copy?", t(draft.kind)),
        {
          modal: true,
          detail:
            draft.revision === "creating"
              ? t(
                  "Creation was not confirmed. Check {0} before creating another copy. Discarding only removes the local draft.",
                  homeName(draft.home),
                )
              : t(
                  "This removes the local draft for {0}.",
                  homeName(draft.home),
                ),
        },
        t("Discard"),
      );
      if (
        !discard ||
        doc.isClosed ||
        doc.version !== version ||
        files.lookup(doc.uri) !== draft
      )
        return;
      // Stage only in the local provider. A cancelled close must leave the
      // confirmed text recoverable without a second save prompt.
      if (doc.isDirty && !(await stage(doc))) return;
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
      window.setStatusBarMessage(t("There are no edits to revert."), 2500);
      return;
    }
    const action = await window.showWarningMessage(
      t("Revert local changes to {0}?", draft.ref.id),
      {
        modal: true,
        detail: t(
          "Restore the original text from {0}. Home Assistant will not be changed.",
          homeName(draft.home),
        ),
      },
      { title: t("Revert Local Changes"), id: "revert" },
      { title: t("Compare with Original"), id: "compare" },
    );
    if (!action) return;
    if (
      doc.isClosed ||
      doc.version !== version ||
      files.lookup(doc.uri) !== draft ||
      draft.original !== text
    )
      throw new Error(
        t("The draft changed. Review it again before reverting."),
      );
    if (action.id === "compare") return compareOriginal(doc, draft);
    const edit = new WorkspaceEdit();
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
      text,
    );
    if (!(await workspace.applyEdit(edit)))
      throw new Error(t("Could not restore the original text."));
    stopInspection(doc);
    if (
      doc.isClosed ||
      doc.getText() !== text ||
      !(await stage(doc)) ||
      doc.getText() !== text ||
      draft.snapshot
    )
      throw new Error(
        t(
          "The local draft changed or could not be saved. Review the current text.",
        ),
      );
  }
  return { pick, compareOriginal, revertLocal };
}
