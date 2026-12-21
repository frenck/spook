import { t } from "../../i18n.ts";
import {
  DataTransferItem,
  DocumentDropEdit,
  FilePermission,
  languages,
  Range,
  SnippetString,
  SnippetTextEdit,
  TextEdit,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
  type TreeDragAndDropController,
} from "vscode";
import { yamlSelector, type ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import {
  unavailableEntry,
  type Entry,
  type Group,
  type Section,
} from "./catalog.ts";
import { planInsertion } from "./catalog-insertion.ts";

const mime = "application/vnd.spook.catalog";

export const dropProblems = {
  get home() {
    return t("Drop it on an automation or script linked to this home.");
  },
  slot: (scope: Entry["scope"]) =>
    t(
      "Drop on a blank row in {0} or on an empty list such as {1}.",
      scope + "s",
      scope + "s: []",
    ),
  unavailable: unavailableEntry,
  get readOnly() {
    return t("This editor is read-only.");
  },
};

type Drag = { handle: string; node: Entry; data: HomeData };

function entry(node: Entry | Group | Section): node is Entry {
  return "id" in node && !("domain" in node);
}

async function writable(doc: TextDocument) {
  if (workspace.fs.isWritableFileSystem(doc.uri.scheme) === false) return false;
  try {
    const { permissions = 0 } = await workspace.fs.stat(doc.uri);
    return !(permissions & FilePermission.Readonly);
  } catch {
    // An unsaved document has nothing on disk yet. The editor decides.
    return true;
  }
}

// Only an opaque handle crosses the workbench, so a drag from a browser or
// another window cannot name an operation. Only the most recent drag of a
// row that is still in the tree, for the same home, can be redeemed, once.
export function catalogDragAndDrop(
  live: (node: Entry) => HomeData | undefined,
  resolve: ResolveSource,
) {
  let drag: Drag | undefined;

  const controller: TreeDragAndDropController<Entry | Group | Section> = {
    dragMimeTypes: [mime],
    dropMimeTypes: [],
    handleDrag(nodes, transfer, token) {
      drag = undefined;
      if (token.isCancellationRequested || nodes.length !== 1) return;

      const [node] = nodes;
      if (!entry(node)) return;

      const data = live(node);
      if (!data) return;

      const handle = crypto.randomUUID();
      drag = { handle, node, data };
      transfer.set(mime, new DataTransferItem(handle));
    },
  };

  function register() {
    return languages.registerDocumentDropEditProvider(
      yamlSelector,
      {
        async provideDocumentDropEdits(doc, position, transfer, token) {
          const item = transfer.get(mime);
          const pending = drag;
          if (!item || !pending || token.isCancellationRequested) return;
          if ((await item.asString()) !== pending.handle) return;

          const { node, data } = pending;
          const version = doc.version;
          const offset = doc.offsetAt(position);
          const current = () =>
            drag === pending &&
            live(node) === data &&
            doc.version === version &&
            !doc.isClosed &&
            !token.isCancellationRequested;
          if (!current()) return;

          if (!(await writable(doc))) {
            if (current())
              void window.showInformationMessage(dropProblems.readOnly);
            return;
          }
          if (!current()) return;

          const plan = await planInsertion(
            data,
            node,
            doc,
            offset,
            resolve,
            current,
          );
          if (!plan) return;
          if (plan.problem) {
            const problem = dropProblems[plan.problem];
            const message =
              typeof problem === "string" ? problem : problem(node.scope);
            if (plan.problem === "unavailable")
              void window.showWarningMessage(message);
            else void window.showInformationMessage(message);
            return;
          }
          drag = undefined;

          return dropEdit(doc, offset, plan, node.scope);
        },
      },
      { dropMimeTypes: [mime] },
    );
  }

  return {
    controller,
    register,
    reset() {
      drag = undefined;
    },
  };
}

// The editor puts the drop text at the pointer, and a drop snippet would get
// its indentation adjusted to that line. The planned row keeps its absolute
// columns instead: the drop text stays empty and the row replaces its slot
// as a snippet that keeps its whitespace. Split at the pointer, so no edit
// overlaps the empty one.
function dropEdit(
  doc: TextDocument,
  offset: number,
  plan: { start: number; end: number; snippet: string },
  scope: Entry["scope"],
) {
  const { start, end, snippet } = plan;
  const split = offset > start && offset < end ? offset : end;
  const row = new SnippetTextEdit(
    new Range(doc.positionAt(start), doc.positionAt(split)),
    new SnippetString(snippet),
  );
  row.keepWhitespace = true;
  const edits: (SnippetTextEdit | TextEdit)[] = [row];
  if (split < end)
    edits.push(
      TextEdit.delete(new Range(doc.positionAt(split), doc.positionAt(end))),
    );

  const edit = new DocumentDropEdit("", t("Insert {0}", t(scope)));
  edit.additionalEdit = new WorkspaceEdit();
  edit.additionalEdit.set(doc.uri, edits);
  return edit;
}
