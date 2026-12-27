import { type TextEditor, type Uri, window, workspace } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import type { Draft } from "../drafts/draft.ts";
import { sourceEntity } from "../explore/entity-at.ts";
import type { Entity } from "../home/entities.ts";
import type { entityCursor } from "./entity-cursor.ts";

// Without an ID there is no entity at the cursor. An ID that the home does not
// know can still have uses in linked files.
type EntityChoice = { id?: string; unknown?: boolean };

// Which entity a search is about: the one at the cursor, or one from a list.
export function entityChoice(
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  entities: () => Promise<Entity[]> | undefined,
  {
    cursorEntity,
    managedCursor,
    entitySource,
  }: ReturnType<typeof entityCursor> & {
    entitySource: ReturnType<typeof registerLinkedEditor>["at"];
  },
) {
  // Both give nothing at all when the text or the cursor moved meanwhile.
  async function inDraft(
    remote: Remote,
    editor: TextEditor,
  ): Promise<EntityChoice | undefined> {
    const doc = editor.document;
    const version = doc.version;
    const position = editor.selection.active;
    const offset = doc.offsetAt(position);
    const cursor = await managedCursor(
      doc,
      position,
      () =>
        current() === remote &&
        window.activeTextEditor === editor &&
        !doc.isClosed &&
        doc.version === version &&
        doc.offsetAt(editor.selection.active) === offset,
    );
    if (cursor?.valid()) return { id: cursor.id };
  }

  async function inLinkedFile(
    remote: Remote,
    editor: TextEditor,
  ): Promise<EntityChoice | undefined> {
    const doc = editor.document;
    const offset = doc.offsetAt(editor.selection.active);
    const active = () =>
      workspace.isTrusted &&
      current() === remote &&
      window.activeTextEditor === editor &&
      doc.offsetAt(editor.selection.active) === offset;
    const source = await entitySource(doc, offset);
    if (!active() || (source && !source.current())) return;
    if (!source?.data) return {};

    const relative = offset - source.start;
    const id = await cursorEntity(
      sourceEntity(source, relative),
      source.text,
      relative,
      source.kind === "dashboard",
    );
    if (!active() || !source.current()) return;
    if (!id) return {};
    // An unknown entity is only looked for in the linked files. Without an
    // answer from the home, every entity is unknown.
    const catalog = await entities()?.catch(() => undefined);
    if (!active() || !source.current()) return;
    return { id, unknown: !catalog?.some((entry) => entry.id === id) };
  }

  async function fromList(remote: Remote) {
    const catalog = await entities();
    if (!catalog || remote !== current()) return;
    const picked = await window.showQuickPick(
      catalog.map((entity) => ({
        label: entity.name || entity.id,
        description: entity.id,
        detail: [entity.state, entity.unit].filter(Boolean).join(" "),
      })),
      {
        title: t("Find where an entity is used") + " · " + homeName(remote),
        placeHolder: t("Choose an entity by name or ID"),
        matchOnDescription: true,
      },
    );
    return picked?.description;
  }

  return async (remote: Remote): Promise<EntityChoice | undefined> => {
    const editor = window.activeTextEditor;
    const draft = editor && lookup(editor.document.uri);
    if (draft && draft.home !== remote.home)
      throw new Error(t("Connect to the home that owns this draft first."));

    let atCursor: EntityChoice | undefined = {};
    if (editor && draft) atCursor = await inDraft(remote, editor);
    else if (editor && workspace.isTrusted)
      atCursor = await inLinkedFile(remote, editor);
    if (!atCursor || atCursor.id) return atCursor;
    return { id: await fromList(remote) };
  };
}
