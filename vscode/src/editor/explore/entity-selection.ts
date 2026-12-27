import { type TextEditor, window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import type { CompletionSource, ResolveSource } from "../completion/source.ts";
import type { ResolveInput } from "../navigation/entities/navigation.ts";
import { docOfPlace, type TargetPlace } from "../targets/names/place.ts";
import { sourceEntity } from "./entity-at.ts";

export type CursorPlace = {
  source: CompletionSource;
  editor: TextEditor;
  // An item from Home, and not a file in a folder.
  managed: boolean;
  // In the text of the source, which can be a part of the file.
  offset: number;
};

// A link in a hover is about the line it is on, wherever the cursor is. When
// that text is gone, the link is about nothing.
async function follow(link: TargetPlace) {
  const editors = window.visibleTextEditors;
  const doc = docOfPlace(
    link,
    editors.map(({ document }) => document),
  );
  const editor = editors.find(({ document }) => document === doc);
  return editor && window.showTextDocument(editor.document, editor.viewColumn);
}

// What the cursor is on, in an editor with something of the connected home.
export class EntitySelection {
  private readonly current: () => Remote | undefined;
  private readonly resolve: ResolveSource;
  private readonly inputEntity?: ResolveInput;

  constructor(
    current: () => Remote | undefined,
    resolve: ResolveSource,
    inputEntity?: ResolveInput,
  ) {
    this.current = current;
    this.resolve = resolve;
    this.inputEntity = inputEntity;
  }

  async read(link?: TargetPlace): Promise<CursorPlace | undefined> {
    const editor = link ? await follow(link) : window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    const offset = link?.offset ?? doc.offsetAt(editor.selection.active);
    const source = await this.resolve(doc, offset);
    if (
      !source?.data ||
      !source.current() ||
      window.activeTextEditor !== editor
    )
      return;
    return {
      source,
      editor,
      managed: doc.uri.scheme === "spook",
      offset: offset - source.start,
    };
  }

  // The entity the cursor is on, without an ID when there is none there.
  // Nothing at all when the editor changed while this was looked up.
  async entity(remote: Remote, { source, editor, offset }: CursorPlace) {
    const doc = editor.document;
    const valid = () =>
      this.current() === remote &&
      source.current() &&
      window.activeTextEditor === editor &&
      doc.offsetAt(editor.selection.active) === source.start + offset;
    if (!valid()) return;

    const written = source.blueprintInput
      ? undefined
      : sourceEntity(source, offset);
    const id =
      written ??
      (await this.inputEntity?.(doc, editor.selection.active, source, valid));
    if (valid()) return { id };
  }
}
