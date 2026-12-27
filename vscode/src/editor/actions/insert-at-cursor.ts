import { SnippetString, window } from "vscode";

import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { type Entry, unavailableEntry } from "./catalog.ts";
import { type Details, planInsertion } from "./catalog-insertion.ts";
import type { CatalogTree } from "./catalog-tree.ts";

// Puts a trigger, condition or action of the Catalog on the row of the cursor.
export async function insertEntry(
  tree: CatalogTree,
  resolve: ResolveSource,
  node: Entry,
  details?: Details,
) {
  const data = tree.home;
  const editor = window.activeTextEditor;
  if (
    !data ||
    !editor ||
    editor.selections.length !== 1 ||
    !editor.selection.isEmpty
  ) {
    void window.showInformationMessage(
      t("Place a single cursor on an empty row in {0}.", node.scope + "s"),
    );
    return;
  }
  const { document: doc, selection } = editor;
  const version = doc.version;
  const current = () =>
    tree.homeOf(node) === data &&
    window.activeTextEditor === editor &&
    doc.version === version &&
    !doc.isClosed &&
    editor.selections.length === 1 &&
    editor.selection.isEqual(selection);
  const plan = await planInsertion(
    resolve,
    { doc, offset: doc.offsetAt(selection.active) },
    { data, node, details },
    current,
  );
  if (!plan) return;

  if (plan.problem === "unavailable") {
    void window.showWarningMessage(unavailableEntry(node.scope));
    return;
  }
  if (plan.problem) {
    void window.showInformationMessage(
      plan.problem === "home"
        ? t("Open an automation or script linked to this home.")
        : t(
            "Place the cursor on a blank row in {0} or on an empty list such as {1}.",
            node.scope + "s",
            node.scope + "s: []",
          ),
    );
    return;
  }

  const inserted = await editor.insertSnippet(
    new SnippetString(plan.snippet),
    rangeOf(doc, plan),
    { undoStopBefore: true, undoStopAfter: true, keepWhitespace: true },
  );
  if (!inserted)
    void window.showWarningMessage(
      t(
        "Could not insert the catalog item. Check that the editor is writable.",
      ),
    );
}
