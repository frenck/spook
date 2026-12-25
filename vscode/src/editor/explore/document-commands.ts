import { Selection, type Uri, window, workspace } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import type { TargetPlace } from "../targets/names/place.ts";
import { pickDocumentEntity, pickEntityUse } from "./document-entities.ts";
import type { EditorActions, entityActions } from "./entity-actions.ts";
import type { CursorPlace, EntitySelection } from "./entity-selection.ts";
import { compareTarget, explainTarget } from "./targets/explain.ts";
import type { EntityTree } from "./tree/entity-tree.ts";

export type DocumentActions = Pick<
  EditorActions,
  "references" | "localReferences"
> & {
  // The saved text of an item that is open.
  original: (uri: Uri) => string | undefined;
};

// The commands about the item in the active editor: its entities, and what the
// target at the cursor reaches. Each ends with the entity that was selected.
export function documentCommands(
  current: () => Remote | undefined,
  tree: EntityTree,
  selection: EntitySelection,
  inspect: ReturnType<typeof entityActions>["inspect"],
  actions: DocumentActions,
) {
  function requireItem(selected?: CursorPlace) {
    if (!selected)
      throw new Error(
        t("Open an item from Home or a linked configuration file."),
      );
    return selected;
  }

  function requireTargets({ source }: CursorPlace) {
    const { kind } = source;
    if (source.templateFlow || (kind !== "automation" && kind !== "script"))
      throw new Error(t("Place the cursor in an automation or script."));
  }

  // Targets are about the place in the editor, so that has to stay as it was.
  function sameEditor(
    remote: Remote,
    { source, editor, managed }: CursorPlace,
  ) {
    return () =>
      current() === remote &&
      source.current() &&
      window.activeTextEditor === editor &&
      (managed || workspace.isTrusted);
  }

  // The list of entities can take a while the first time, and says which ones
  // this home does not have.
  async function catalogFor(valid: () => boolean) {
    if (!valid()) return;
    const catalog = await tree.load();
    return catalog && valid() ? catalog : undefined;
  }

  async function open(
    remote: Remote,
    { managed }: CursorPlace,
    id: string,
    exists: boolean,
  ) {
    if (!exists && !managed) return actions.localReferences(remote, id);
    if (!exists && can(remote, "editor.search"))
      return actions.references(remote, id);
    return inspect(remote, id);
  }

  async function listEntities(remote: Remote) {
    const read = await selection.read();
    if (remote !== current()) return;
    const selected = requireItem(read);
    const { source } = selected;
    const valid = () => current() === remote && source.current();
    const catalog = await catalogFor(valid);
    if (!catalog) return;

    const { entities } = catalog;
    let id: string | undefined;
    if (source.documentEntities)
      id = await pickEntityUse(source.documentEntities(), "file", entities);
    else if (source.kind)
      id = await pickDocumentEntity(source.text, source.kind, entities);
    if (id && valid()) return open(remote, selected, id, entities.has(id));
  }

  async function explain(remote: Remote, link?: TargetPlace) {
    const read = await selection.read(link);
    if (remote !== current() || (link && !read)) return;
    const selected = requireItem(read);
    requireTargets(selected);
    const valid = sameEditor(remote, selected);
    const catalog = await catalogFor(valid);
    if (!catalog) return;

    const { source, editor, offset } = selected;
    const doc = editor.document;
    const id = await explainTarget(
      remote,
      { text: source.text, offset },
      valid,
      {
        data: source.data,
        reveal(start, end) {
          if (!valid()) return;
          editor.selection = new Selection(
            doc.positionAt(source.start + start),
            doc.positionAt(source.start + end),
          );
          editor.revealRange(editor.selection);
        },
        lineOffset: source.start ? doc.positionAt(source.start).line : 0,
      },
    );
    if (id && valid())
      return open(remote, selected, id, catalog.entities.has(id));
  }

  async function compare(remote: Remote) {
    const read = await selection.read();
    if (remote !== current()) return;
    const selected = requireItem(read);
    requireTargets(selected);
    if (!selected.managed)
      throw new Error(
        t(
          "Open a managed automation or script to compare its target with the saved version.",
        ),
      );
    const sameText = sameEditor(remote, selected);
    const catalog = await catalogFor(sameText);
    if (!catalog) return;

    const { source, editor, offset } = selected;
    const { uri } = editor.document;
    const saved = actions.original(uri);
    if (saved === undefined)
      throw new Error(t("There is no saved version to compare with."));
    const valid = () => sameText() && actions.original(uri) === saved;
    const id = await compareTarget(
      remote,
      { saved, text: source.text, offset },
      valid,
      source.data,
    );
    if (id && valid())
      return open(remote, selected, id, catalog.entities.has(id));
  }

  return { listEntities, explain, compare };
}
