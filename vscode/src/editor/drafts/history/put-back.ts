import {
  commands,
  Range,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
  type Uri,
} from "vscode";
import { homeName } from "../../../connection/home-name.ts";
import { t } from "../../../i18n.ts";
import { showFailure } from "../../open-update.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import { quotesLike } from "../../yaml/write.ts";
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

// A version that somebody looks at, next to what Home Assistant has now.
export type Shown = {
  item: HistoryItem;
  text: string;
  // What the version was compared with. Not there without a connection.
  saved?: Pick<ManagedDocument, "revision">;
  // Finds or opens the draft that takes the version.
  open: () => Promise<TextDocument | undefined>;
};

export type Review = Shown & {
  uri: Uri;
  // What the version is called in the title of the comparison.
  name: string;
  // Without it, the draft is what to compare with.
  saved?: ManagedDocument;
  draft?: TextDocument;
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
    compared: Shown["saved"],
    valid: () => boolean,
  ) {
    const attached = () =>
      valid() && !doc.isClosed && files.lookup(doc.uri) === draft;

    const saved = compared && (await draft.remote(api));
    if (saved && saved.revision !== compared.revision)
      throw new Error(
        t(
          "{0} changed in Home Assistant again. Compare it once more before you put a version back.",
          draft.ref.id,
        ),
      );
    if (!attached()) throw moved();

    const before = doc.getText();
    const quoted = quotesLike(version, before);
    const text = before.includes("\r\n")
      ? quoted.replace(/\r?\n/g, "\r\n")
      : quoted;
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

  async function putBack({ text, saved, open }: Shown, valid: () => boolean) {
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
  async function ask(shown: Shown, question: string, valid: () => boolean) {
    const choice = await window.showInformationMessage(
      question,
      t("Put It Back"),
    );
    if (choice) await putBack(shown, valid);
  }

  function offer(shown: Shown, question: string, valid = sameVisit()) {
    void ask(shown, question, valid).catch((error) =>
      showFailure(error, t("Could not put this version back.")),
    );
  }

  async function review(review: Review) {
    const { uri, item, text, name, saved, draft } = review;
    const valid = sameVisit();
    const edited = draft?.getText() ?? "";
    const now = saved
      ? files.comparison(uri, saved, text)
      : files.originalComparison(uri, edited);
    const then = saved ? text : quotesLike(text, edited);
    await commands.executeCommand(
      "vscode.diff",
      now,
      files.originalComparison(uri, then),
      `${item.ref.id} · ${homeName(item.home)} · ${saved ? "Saved" : "Draft"} ↔ ${name}`,
      { preview: false },
    );
    if (!valid()) return;
    offer(
      review,
      t(
        "Put this version of {0} back as a draft? Nothing changes in your home until you save it.",
        item.ref.id,
      ),
      valid,
    );
  }

  return {
    review,
    // For a difference that is on the screen already, from before a change to
    // what Home Assistant has now.
    offerBefore(shown: Shown) {
      const { ref } = shown.item;
      offer(
        shown,
        t(
          "Put the version of {0} from before this change back as a draft? Nothing changes in your home until you save it.",
          ref.id,
        ),
      );
    },
  };
}
