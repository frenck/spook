import {
  CodeAction,
  CodeActionKind,
  commands,
  type ExtensionContext,
  languages,
  Range,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { momentText, t } from "../../i18n.ts";
import { tellAway } from "../away-notice.ts";
import type { Draft } from "../drafts/draft.ts";
import { draftTitle } from "../workspace/changes/title.ts";
import { reportError } from "../workspace/document-commands.ts";
import { registerPreviews } from "../yaml/diff-preview.ts";
import { entityAt, entryEdit } from "./entry.ts";
import { leftOut } from "./left-out.ts";
import {
  asItIsNow,
  besideTheRoom,
  canBeSet,
  roomNow,
  sceneEntities,
} from "./room.ts";

type Host = {
  current: () => Remote | undefined;
  away: () => Away | undefined;
  lookup: (uri: Uri) => Draft | undefined;
};

// A scene beside the room it is for. What the room is like is asked again
// every time, and never kept.
export function registerSceneRoom(
  context: ExtensionContext,
  { current, away, lookup }: Host,
) {
  const previews = registerPreviews(context, "spook-room");

  function scene(doc: TextDocument | undefined) {
    const draft = doc && lookup(doc.uri);
    return draft?.kind === "scene" ? draft : undefined;
  }

  // The states of this moment, or nothing when somebody left in between.
  async function states(draft: Draft) {
    const remote = current();
    if (remote?.home !== draft.home)
      throw new Error(t("Connect to the home that owns this draft first."));
    const raw = await remote.client.request("get_states");
    return current() === remote ? raw : undefined;
  }

  async function compare() {
    const doc = window.activeTextEditor?.document;
    const draft = scene(doc);
    if (!doc || !draft) throw new Error(t("Open a scene first."));
    const gone = away();
    if (gone) return tellAway(gone);

    const raw = await states(draft);
    if (!raw || doc.isClosed) return;
    const text = doc.getText();
    const at = Date.now();
    const beside = besideTheRoom(text, roomNow(raw));
    const name = draftTitle(text, "scene") ?? draft.ref.id;
    if (!beside.compared)
      return void window.showInformationMessage(
        beside.scene
          ? t("Nothing in {0} can be compared with the room now.", name)
          : t("There is nothing in {0} yet.", name),
      );
    await previews.show(
      t("{0} · Scene ↔ Room at {1}", name, momentText(at)),
      beside.scene,
      beside.room,
    );
    if (beside.scene === beside.room)
      void window.showInformationMessage(
        t("What {0} says is how the room is now.", name),
      );
  }

  async function update(uri: string, id: string) {
    const editor = window.activeTextEditor;
    const doc = editor?.document;
    const draft = scene(doc);
    if (!doc || !draft || doc.uri.toString() !== uri) return;
    const gone = away();
    if (gone) return tellAway(gone);

    const { version } = doc;
    const raw = await states(draft);
    if (!raw) return;
    if (
      window.activeTextEditor !== editor ||
      doc.version !== version ||
      lookup(doc.uri) !== draft ||
      draft.busy
    )
      throw new Error(t("The draft or connection changed. Try again."));

    const entry = sceneEntities(doc.getText()).get(id);
    const value = entry && canBeSet(id) && asItIsNow(id, raw, entry);
    if (!value) {
      const message = leftOut([id], roomNow(raw));
      if (message) void window.showWarningMessage(message);
      return;
    }
    const change = entryEdit(doc, id, value);
    const applied =
      change &&
      (await editor.edit((edit) =>
        edit.replace(
          new Range(doc.positionAt(change.start), doc.positionAt(change.end)),
          change.text,
        ),
      ));
    if (!applied)
      throw new Error(t("Could not apply the captured states. Try again."));
  }

  const reporting =
    <Args extends unknown[]>(run: (...args: Args) => Promise<unknown>) =>
    async (...args: Args) => {
      try {
        await run(...args);
      } catch (error) {
        await reportError(error);
      }
    };

  context.subscriptions.push(
    commands.registerCommand("spook.compareWithRoom", reporting(compare)),
    commands.registerCommand("spook.updateFromRoom", reporting(update)),
    languages.registerCodeActionsProvider(
      { scheme: "spook" },
      {
        provideCodeActions(doc, range, { only }) {
          const draft = scene(doc);
          if (
            !draft ||
            draft.busy ||
            !workspace.isTrusted ||
            current()?.home !== draft.home ||
            (only && !only.contains(CodeActionKind.QuickFix))
          )
            return;
          const id = entityAt(doc, doc.offsetAt(range.start));
          if (!id || !canBeSet(id)) return;

          const title = t("Update from the Room");
          const fix = new CodeAction(title, CodeActionKind.QuickFix);
          fix.command = {
            title,
            command: "spook.updateFromRoom",
            arguments: [doc.uri.toString(), id],
          };
          return [fix];
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
  );
  return { clear: previews.clear };
}
