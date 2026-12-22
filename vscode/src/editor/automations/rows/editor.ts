import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  commands,
  Disposable,
  languages,
  Range,
  Selection,
  window,
  type TextDocument,
} from "vscode";
import { t } from "../../../i18n.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import { checkSectionEdit } from "../../configuration/sections.ts";
import { disabledRows, editableRows, rowEdit, type Operation } from "./plan.ts";

const ids: Record<Operation, string> = {
  up: "spook.moveRowUp",
  down: "spook.moveRowDown",
  duplicate: "spook.duplicateRow",
  toggle: "spook.toggleRow",
  unwrap: "spook.unwrapRow",
};
const operations = Object.keys(ids) as Operation[];

function title(operation: Operation, disabled: boolean | undefined) {
  switch (operation) {
    case "up":
      return t("Move Up");
    case "down":
      return t("Move Down");
    case "duplicate":
      return t("Duplicate");
    case "toggle":
      return disabled ? t("Enable") : t("Disable");
    case "unwrap":
      return t("Take the steps out of this block");
  }
}

// Triggers, conditions and steps are a few lines each. Handle them whole.
export function registerRowEditing(resolve: ResolveSource) {
  async function read(doc: TextDocument, selection: Range) {
    const source = await resolve(doc, doc.offsetAt(selection.start));
    if (!source?.current()) return;
    if (doc.uri.scheme !== "spook") {
      try {
        checkSectionEdit(doc, source);
      } catch {
        return;
      }
    }

    // Whole lines end at the start of the next one, which is not selected.
    const picked = doc.getText(selection);
    const lead = picked.trim() ? picked.search(/\S/) : 0;
    const from = doc.offsetAt(selection.start) - source.start + lead;
    const to = from - lead + picked.trimEnd().length;
    const rows = editableRows(
      source.text,
      source.kind,
      from,
      Math.max(from, to),
    );
    if (rows) return { source, rows };
  }

  async function run(operation: Operation) {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const { document: doc, selection } = editor;
    const { version } = doc;
    const found = await read(doc, selection);
    if (window.activeTextEditor !== editor || doc.version !== version) return;
    const edit = found && rowEdit(found.source.text, found.rows, operation);
    if (!edit) {
      void window.showInformationMessage(
        t(
          "Place the cursor on a trigger, condition or step where this is possible.",
        ),
      );
      return;
    }

    const { start } = found.source;
    const range = new Range(
      doc.positionAt(start + edit.start),
      doc.positionAt(start + edit.end),
    );
    if (!(await editor.edit((builder) => builder.replace(range, edit.text))))
      return;
    // Stay on the row, so the same command can be used again.
    const at = doc.positionAt(start + edit.cursor);
    editor.selection = new Selection(at, at);
    editor.revealRange(editor.selection);
  }

  const kind = CodeActionKind.RefactorRewrite;
  const provider = languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, range, context, token) {
        if (
          context.triggerKind === CodeActionTriggerKind.Automatic ||
          (context.only && !context.only.intersects(kind))
        )
          return;
        const found = await read(doc, range);
        if (!found || token.isCancellationRequested) return;
        const { source, rows } = found;
        const disabled = disabledRows(rows);
        return operations.flatMap((operation) => {
          if (!rowEdit(source.text, rows, operation)) return [];
          const action = new CodeAction(title(operation, disabled), kind);
          action.command = { command: ids[operation], title: action.title };
          return [action];
        });
      },
    },
    { providedCodeActionKinds: [kind] },
  );
  return Disposable.from(
    provider,
    ...operations.map((operation) =>
      commands.registerCommand(ids[operation], () => run(operation)),
    ),
  );
}
