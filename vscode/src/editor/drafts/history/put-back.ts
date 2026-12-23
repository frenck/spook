import {
  commands,
  Range,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
  type Uri,
} from "vscode";
import { homeHost } from "../../../connection/home.ts";
import { t } from "../../../i18n.ts";
import { showFailure } from "../../open-update.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import type { Draft, EditorAPI, ManagedDocument } from "../draft.ts";
import { stage } from "../stage.ts";
import type { HistoryItem } from "./versions.ts";

type Options = {
  api: EditorAPI;
  files: Pick<
    DraftFiles,
    "comparison" | "originalComparison" | "lookup" | "persist"
  >;
  stopInspection: (doc: TextDocument) => void;
  changed: () => void;
  // Gives a check that fails once somebody signs out or chooses another home.
  sameVisit: () => () => boolean;
};

export type Review = {
  uri: Uri;
  item: HistoryItem;
  text: string;
  // What the version is called in the title of the comparison.
  name: string;
  // What Home Assistant has now. Without it, the draft is what to compare with.
  saved?: ManagedDocument;
  draft?: TextDocument;
  // Finds or opens the draft that takes the version.
  open: () => Promise<TextDocument | undefined>;
};

export type PutBack = ReturnType<typeof puttingBack>;

// Shows an older version next to the one of today, and can make it the draft.
// Home Assistant only gets it when somebody saves that draft.
export function puttingBack({
  api,
  files,
  stopInspection,
  changed,
  sameVisit,
}: Options) {
  function moved() {
    return new Error(t("The draft changed. Nothing was put back."));
  }

  async function mayReplace(doc: TextDocument, draft: Draft, text: string) {
    if ((!doc.isDirty && !draft.snapshot) || doc.getText() === text)
      return true;
    const replace = t("Replace My Edits");
    const choice = await window.showWarningMessage(
      t("Replace your edits to {0}?", draft.ref.id),
      {
        modal: true,
        detail: t(
          "This draft has edits that are not in Home Assistant yet. This version replaces them. Undo in the editor brings them back while the tab is open.",
        ),
      },
      replace,
    );
    return choice === replace;
  }

  async function write(doc: TextDocument, text: string) {
    const before = doc.getText();
    if (before === text) return;
    const edit = new WorkspaceEdit();
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(0), doc.positionAt(before.length)),
      text,
    );
    if (!(await workspace.applyEdit(edit)))
      throw new Error(t("Could not put this version back."));
  }

  async function replace(
    doc: TextDocument,
    draft: Draft,
    version: string,
    saved: ManagedDocument | undefined,
    valid: () => boolean,
  ) {
    const attached = () =>
      valid() && !doc.isClosed && files.lookup(doc.uri) === draft;

    if (saved && (await draft.remote(api)).revision !== saved.revision)
      throw new Error(
        t(
          "{0} changed in Home Assistant again. Compare it once more before you put a version back.",
          draft.ref.id,
        ),
      );
    if (!attached()) throw moved();

    const before = doc.getText();
    const text = before.includes("\r\n")
      ? version.replace(/\r?\n/g, "\r\n")
      : version;
    if (!(await mayReplace(doc, draft, text))) return;
    if (!attached() || doc.getText() !== before) throw moved();

    await write(doc, text);
    if (!attached() || doc.getText() !== text) throw moved();
    stopInspection(doc);

    // The comparison was with a newer version than the draft started from.
    if (saved && saved.revision !== draft.revision) {
      draft.rebase(saved, text);
      await files.persist(doc.uri, draft);
    }
    if (!(await stage(doc)) || draft.text !== text)
      throw new Error(
        t("Could not confirm the draft. Review it before saving."),
      );

    await window.showTextDocument(doc, { preview: false });
    window.setStatusBarMessage(
      "$(check) " +
        t("This version is back as a draft. Save it to use it in your home."),
      6000,
    );
  }

  async function putBack({ text, saved, open }: Review, valid: () => boolean) {
    const doc = await open();
    const draft = doc && files.lookup(doc.uri);
    if (!draft || !valid()) throw moved();
    if (draft.busy)
      throw new Error(t("An operation is already in progress for this draft."));

    draft.busy = true;
    try {
      await replace(doc, draft, text, saved, valid);
    } finally {
      draft.busy = false;
      changed();
    }
  }

  // This message can stay for a long time. The draft stays free in between, so
  // everything is checked again once somebody answers.
  async function offer(review: Review, valid: () => boolean) {
    const { ref, home } = review.item;
    const choice = await window.showInformationMessage(
      t(
        "Put this version of {0} back as a draft? Nothing changes in {1} until you save it.",
        ref.id,
        homeHost(home),
      ),
      t("Put Back as Draft"),
    );
    if (choice) await putBack(review, valid);
  }

  async function review(review: Review) {
    const { uri, item, text, name, saved, draft } = review;
    const valid = sameVisit();
    const now = saved
      ? files.comparison(uri, saved)
      : files.originalComparison(uri, draft?.getText() ?? "");
    await commands.executeCommand(
      "vscode.diff",
      now,
      files.originalComparison(uri, text),
      `${item.ref.id} · ${homeHost(item.home)} · ${saved ? "Saved" : "Draft"} ↔ ${name}`,
      { preview: false },
    );
    if (!valid()) return;
    void offer(review, valid).catch((error) =>
      showFailure(error, t("Could not put this version back.")),
    );
  }

  return { review };
}
