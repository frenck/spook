import {
  type Selection,
  type TextDocument,
  type ViewColumn,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { iconPosition } from "./icon-position.ts";

// A cursor in a document, and the text it was in.
export type Cursor = {
  doc: TextDocument;
  version: number;
  selection: Selection;
  column?: ViewColumn;
};

export function cursorNow(): Cursor | undefined {
  const editor = window.activeTextEditor;
  if (!editor || editor.selections.length !== 1) return;
  return {
    doc: editor.document,
    version: editor.document.version,
    selection: editor.selection,
    column: editor.viewColumn,
  };
}

function inform(message: string) {
  void window.showInformationMessage(message);
}

// Replaces the icon at the cursor. The tab covers the editor with the cursor,
// so that one is shown again first.
export async function insertIcon(
  id: string,
  { doc, version, selection, column }: Cursor,
  {
    fromTab,
    resolve,
    home,
    wanted,
    sameHome,
  }: {
    fromTab: boolean;
    resolve: ResolveSource;
    home: () => HomeData | undefined;
    // The view that asked still shows the same icons.
    wanted: () => boolean;
    // Showing the source can hide that view, and then only this still counts.
    sameHome: () => boolean;
  },
) {
  const editor = window.activeTextEditor;
  const unchanged = () => !doc.isClosed && doc.version === version;
  const cursor = doc.offsetAt(selection.active);
  const source = await resolve(doc, cursor);
  if (!wanted() || !unchanged()) return;
  if (
    !fromTab &&
    (!editor ||
      editor !== window.activeTextEditor ||
      !editor.selection.isEqual(selection))
  )
    return;
  if (
    !source?.data?.iconCatalog ||
    source.data.iconCatalog !== home()?.iconCatalog ||
    !source.current()
  )
    return inform(
      t("Open an item from Home or a configuration file linked to this home."),
    );

  const span = iconPosition(doc.getText(), cursor);
  if (
    !span ||
    doc.offsetAt(selection.start) < span.start ||
    doc.offsetAt(selection.end) > span.end
  )
    return inform(t("Place the cursor in a literal icon value first."));

  const range = rangeOf(doc, span);
  const sourceEditor = fromTab
    ? await window.showTextDocument(doc, { viewColumn: column, preview: false })
    : editor;
  if (
    !sourceEditor ||
    sourceEditor !== window.activeTextEditor ||
    sourceEditor.document !== doc ||
    !unchanged() ||
    !sameHome() ||
    !source.current() ||
    sourceEditor.selections.length !== 1 ||
    !sourceEditor.selection.isEqual(selection)
  )
    return;
  if (!(await sourceEditor.edit((builder) => builder.replace(range, id))))
    void window.showWarningMessage(
      t("The icon could not be inserted. Check that the editor is writable."),
    );
}
