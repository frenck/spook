import {
  StatusBarAlignment,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import { displayName, homeHost } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { longAgoText, t } from "../../../i18n.ts";
import { accessible } from "../../accessibility.ts";
import type { Draft } from "../../drafts/draft.ts";
import { longAgo } from "../../drafts/restore.ts";
import { shorten } from "../../drafts/shorten.ts";
import type { DraftFiles } from "../draft-files.ts";
import { draftTitle } from "./title.ts";

// Somebody who reopens a draft after weeks may not remember it. Say how old it
// is once, next to where a save would go, until they edit it or move on.
export function oldDraftNotice(
  context: ExtensionContext,
  files: Pick<DraftFiles, "lookup" | "lastEdited" | "onDraftChange">,
  current: () => Remote | undefined,
) {
  const status = window.createStatusBarItem(
    "spook.oldDraft",
    StatusBarAlignment.Left,
    86,
  );
  status.name = t("Spook draft age");
  const told = new WeakSet<Draft>();
  let shown: Draft | undefined;

  function hide() {
    shown = undefined;
    status.hide();
  }

  function display() {
    const doc = window.activeTextEditor?.document;
    // No editor in front can also be a list that has the focus for a moment.
    if (!doc) return status.hide();

    const draft = files.lookup(doc.uri);
    if (!draft || !(doc.isDirty || draft.snapshot)) return hide();
    const edited = files.lastEdited(doc, draft);
    if (edited === undefined || !longAgo(edited)) return hide();

    if (shown !== draft) {
      if (told.has(draft)) return hide();
      told.add(draft);
      shown = draft;
    }
    show(doc, draft, edited);
  }

  function show(doc: TextDocument, draft: Draft, edited: number) {
    const age = t("Your draft from {0}.", longAgoText(edited));
    // The tab itself keeps asking the home. Only repeat what it knows now.
    const remote = current();
    const moved =
      remote?.home === draft.home && draft.conflict && !draft.unanswered;
    const sentence = (nameLimit: number, homeLimit: number) => {
      if (!moved) return age;
      const name = draftTitle(doc.getText(), draft.kind) ?? draft.ref.id;
      const home = displayName(remote.name, homeHost(remote.home));
      return [
        age,
        t(
          "{0} changed in {1} since.",
          shorten(name, nameLimit),
          shorten(home, homeLimit),
        ),
      ].join(" ");
    };

    status.text = "$(history) " + sentence(40, 24);
    status.tooltip = draft.isNew
      ? age
      : [
          sentence(Infinity, Infinity),
          t("Select to compare it with the saved version."),
        ].join(" ");
    status.command = draft.isNew
      ? undefined
      : {
          title: t("Compare with Saved"),
          command: "spook.compareDocument",
          arguments: [doc.uri],
        };
    status.accessibilityInformation = accessible(status.tooltip);
    status.show();
  }

  context.subscriptions.push(
    status,
    files.onDraftChange(display),
    window.onDidChangeActiveTextEditor(display),
    workspace.onDidChangeTextDocument(({ document }) => {
      if (window.activeTextEditor?.document === document) display();
    }),
  );
  display();
  return { refresh: display };
}
