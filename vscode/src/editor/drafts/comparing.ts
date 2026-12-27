import { commands, type TextDocument, window } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { HomeData } from "../home/home-data.ts";
import type { SummaryAbove } from "../summary/above.ts";
import { fromTheTop } from "../summary/top.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { quotesLike } from "../yaml/write.ts";
import {
  type Draft,
  type EditorAPI,
  type ManagedDocument,
  render,
} from "./draft.ts";
import type { PutBack } from "./history/put-back.ts";
import { accessIssue } from "./incoming.ts";
import { historyItem } from "./previous.ts";
import type { ReadGuard } from "./read-guard.ts";

export type ComparingOptions = {
  api: EditorAPI;
  files: Pick<DraftFiles, "comparison" | "originalComparison">;
  current: () => Remote | undefined;
  dataFor?: (doc: TextDocument) => HomeData | undefined;
  putBack: PutBack;
  // The text of an earlier version, when it was kept.
  findVersion: (draft: Draft, revision: string) => Promise<string | undefined>;
  compareOriginal: (doc: TextDocument, draft: Draft) => Promise<void>;
  summary: SummaryAbove;
  // Asks what the draft would do now, compared to what is saved.
  tryNow: (doc: TextDocument) => Promise<void>;
};

// Shows a draft next to what is saved, or one saved version next to another.
export function draftComparisons(
  {
    api,
    files,
    current,
    dataFor,
    putBack,
    findVersion,
    compareOriginal,
    summary,
    tryNow,
  }: ComparingOptions,
  readGuard: ReadGuard,
) {
  const { comparison } = files;

  // The home changed after the draft started, so there are two answers.
  async function chooseOriginal(draft: Draft) {
    const choice = await window.showQuickPick(
      [
        {
          label: t("Compare with Saved"),
          detail: t("What Home Assistant has now."),
          original: false,
        },
        {
          label: t("Compare with Original"),
          detail: t("What Home Assistant had when you started this draft."),
          original: true,
        },
      ],
      {
        title: `${draft.ref.id} · ${homeName(draft.home)}`,
        placeHolder: t(
          "Home Assistant changed since you started this draft. Choose what to compare it with.",
        ),
      },
    );
    return choice?.original;
  }

  async function compare(doc: TextDocument, draft: Draft) {
    if (current()?.home !== draft.home) return compareOriginal(doc, draft);

    const check = readGuard(doc, draft);
    let item: ManagedDocument;
    try {
      item = await draft.remote(api);
    } catch (error) {
      // Without a saved version, what the draft started from is all there is.
      if (draft.original === undefined || !accessIssue(error)) throw error;
      check();
      return compareOriginal(doc, draft);
    }
    check();

    if (draft.original !== undefined && item.revision !== draft.revision) {
      const original = await chooseOriginal(draft);
      if (original === undefined) return;
      check();
      if (original) return compareOriginal(doc, draft);
    }

    const show = await summary.prepare({
      before: render(item.config),
      after: doc.getText(),
      shape: { kind: draft.kind },
      home: () => dataFor?.(doc),
      tryNow:
        draft.kind === "automation" || draft.kind === "script"
          ? () => tryNow(doc)
          : undefined,
    });
    check();

    const uri = comparison(doc.uri, item);
    await commands.executeCommand(
      "vscode.diff",
      uri,
      doc.uri,
      `${draft.ref.id} · ${homeName(draft.home)} · Saved ↔ Draft`,
      fromTheTop(),
    );
    show(uri, doc.uri);
  }

  // For a change that was saved outside this tab. A tab with edits still shows
  // the version from before it, so that one is compared with what is saved now.
  async function seeChange(
    doc: TextDocument,
    draft: Draft,
    change: { revision: string; text?: string },
  ) {
    // A tab without edits has the new version already, also when the connection
    // is gone since.
    const check = draft.conflict ? readGuard(doc, draft) : undefined;
    const saved = check && (await draft.remote(api));
    check?.();
    const before = change.text ?? (await findVersion(draft, change.revision));
    check?.();

    const now = saved ? comparison(doc.uri, saved, before) : doc.uri;
    const nowText = saved ? render(saved.config) : doc.getText();
    const known = before !== undefined;
    // Without the version it started from, the draft itself has to do.
    if (known || saved) {
      const show = await summary.prepare({
        before: known ? before : nowText,
        after: known ? nowText : doc.getText(),
        shape: { kind: draft.kind },
        home: () => dataFor?.(doc),
      });
      check?.();

      const left = known
        ? files.originalComparison(
            doc.uri,
            saved ? before : quotesLike(before, nowText),
          )
        : now;
      const right = known ? now : doc.uri;
      await commands.executeCommand(
        "vscode.diff",
        left,
        right,
        `${draft.ref.id} · ${homeName(draft.home)} · ${known ? "Before ↔ Saved" : "Saved ↔ Draft"}`,
        fromTheTop(),
      );
      show(left, right);
    }
    if (!known) {
      void window.showInformationMessage(
        t("Spook did not see the version from before this change."),
      );
      return;
    }
    putBack.offerBefore({
      item: historyItem(draft),
      text: before,
      saved:
        saved ??
        (current()?.home === draft.home
          ? { revision: draft.revision }
          : undefined),
      open: () => Promise.resolve(doc),
    });
  }

  async function restorePrevious(doc: TextDocument, draft: Draft) {
    const attached = readGuard(doc, draft);
    function check() {
      attached();
      if (doc.isDirty || doc.getText() !== draft.text)
        throw new Error(
          t("The draft or connection changed. Restore cancelled."),
        );
    }
    check();
    const { saved, previous } = await draft.reviewPrevious(api);
    check();
    await window.showTextDocument(doc, { preview: false });
    check();
    await putBack.review({
      uri: doc.uri,
      item: historyItem(draft),
      text: previous.text,
      name: "Previous",
      saved,
      open: () => Promise.resolve(doc),
    });
  }

  return { compare, seeChange, restorePrevious };
}
