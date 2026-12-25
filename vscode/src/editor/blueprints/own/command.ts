import {
  commands,
  type ExtensionContext,
  type TextDocument,
  type TextEditor,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../../connection/away.ts";
import type { Remote } from "../../../connection/session.ts";
import { setContext } from "../../../context-key.ts";
import { fewText, t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { tellAway } from "../../away-notice.ts";
import { type Draft, parseDraft } from "../../drafts/draft.ts";
import { requireSpook } from "../../too-old.ts";
import { draftTitle } from "../../workspace/changes/title.ts";
import { reportError } from "../../workspace/document-commands.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import { registerYamlReview } from "../../yaml/review.ts";
import { ownText } from "./text.ts";

type Host = {
  current: () => Remote | undefined;
  away: () => Away | undefined;
  lookup: (uri: Uri) => Draft | undefined;
  // Gives a check that fails once somebody signs out or chooses another home.
  sameVisit: () => () => boolean;
};

function usesBlueprint(doc: TextDocument, draft: Draft | undefined) {
  return (
    (draft?.kind === "automation" || draft?.kind === "script") &&
    /^use_blueprint[ \t]*:/m.test(doc.getText())
  );
}

// Turns an automation or script of a blueprint into one of its own. It does
// exactly the same, and no longer follows the blueprint.
export function registerOwnBlueprint(
  context: ExtensionContext,
  { current, away, lookup, sameVisit }: Host,
) {
  const review = registerYamlReview(
    context,
    "spook-own",
    t("Could not show the difference."),
  );

  async function whole(remote: Remote, draft: Draft, text: string) {
    const config = parseDraft(text, draft.kind);
    if (!mapping(config.use_blueprint))
      throw new Error(t("This does not use a blueprint."));
    const result = await remote.client.request<Record<string, unknown>>(
      "spook/editor/fill_in_blueprint",
      { kind: draft.kind, config },
    );
    if (typeof result.problem === "string")
      throw new Error(
        t("Home Assistant cannot fill in this blueprint: {0}", result.problem),
      );
    if (!mapping(result.config) || !Array.isArray(result.not_kept))
      throw new Error(t("Home Assistant did not say what the blueprint does."));
    return { config: result.config, notKept: result.not_kept.map(String) };
  }

  async function makeOwn(editor: TextEditor) {
    const doc = editor.document;
    const draft = lookup(doc.uri);
    if (!draft || !workspace.isTrusted)
      throw new Error(t("Select a Spook draft first."));
    const gone = away();
    if (gone) return tellAway(gone);
    const remote = current();
    if (remote?.home !== draft.home)
      throw new Error(t("Connect to the home that owns this draft first."));
    requireSpook(remote, "editor.fill_in_blueprint", "ownBlueprint");

    const { version } = doc;
    const { revision } = draft;
    const visit = sameVisit();
    const valid = () =>
      workspace.isTrusted &&
      !doc.isClosed &&
      doc.version === version &&
      lookup(doc.uri) === draft &&
      draft.revision === revision &&
      !draft.busy &&
      visit();
    function check() {
      if (!valid())
        throw new Error(t("The draft or connection changed. Try again."));
    }

    const before = doc.getText();
    const { config, notKept } = await whole(remote, draft, before);
    check();
    const { start, end, text, next, comments } = ownText(
      before,
      draft.kind,
      config,
    );

    const approved = await review(
      editor,
      t("Make this my own"),
      next,
      valid,
      [
        t(
          "Make {0} your own? It keeps doing exactly the same, and no longer follows the blueprint: an update of the blueprint does not reach it any more.",
          draftTitle(before, draft.kind) ?? draft.ref.id,
        ),
        ...(comments.length
          ? [t("These comments do not come along: {0}.", fewText(comments))]
          : []),
        t("Comments inside the blueprint do not come along."),
        ...(notKept.length
          ? [
              t(
                "Home Assistant can only save this as text, so check what uses it: {0}.",
                fewText(notKept),
              ),
            ]
          : []),
        t("Apply to the draft? Your home gets it when you save."),
      ].join(" "),
      true,
      { over: () => !visit(), opened() {} },
    );
    if (!approved) return;
    check();

    const target = window.activeTextEditor;
    const applied =
      target?.document === doc &&
      (await target.edit((edit) =>
        edit.replace(rangeOf(doc, { start, end }), text),
      ));
    if (!applied)
      throw new Error(t("VS Code could not apply the reviewed changes."));
  }

  // The menu only has it where there is a blueprint to leave.
  let known = false;
  function tell() {
    const doc = window.activeTextEditor?.document;
    const next = !!doc && usesBlueprint(doc, lookup(doc.uri));
    if (next === known) return;
    known = next;
    void setContext("spook.usesBlueprint", next);
  }

  context.subscriptions.push(
    commands.registerCommand("spook.makeThisMyOwn", async () => {
      const editor = window.activeTextEditor;
      try {
        if (!editor) throw new Error(t("Select a Spook draft first."));
        await makeOwn(editor);
      } catch (error) {
        await reportError(error);
      }
    }),
    window.onDidChangeActiveTextEditor(tell),
    workspace.onDidChangeTextDocument(({ document }) => {
      if (document === window.activeTextEditor?.document) tell();
    }),
  );
  return { tell };
}
