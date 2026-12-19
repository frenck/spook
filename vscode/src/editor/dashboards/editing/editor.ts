import {
  CodeAction,
  CodeActionKind,
  commands,
  Disposable,
  env,
  languages,
  Range,
  Selection,
  window,
  type TextDocument,
} from "vscode";
import type { ResolveSource } from "../../completion/source.ts";
import { cardAt, type Operation } from "./cards.ts";

const actions = {
  duplicate: ["spook.duplicateDashboardCard", "Duplicate Card"],
  up: ["spook.moveDashboardCardUp", "Move Card Up"],
  down: ["spook.moveDashboardCardDown", "Move Card Down"],
  copy: ["spook.copyDashboardCardYaml", "Copy Card YAML"],
} as const;

type Target = { uri: string; version: number; offset: number };

export function registerDashboardEditing(resolve: ResolveSource): Disposable {
  async function locate(doc: TextDocument, offset: number) {
    if (doc.uri.scheme !== "spook") return;
    const version = doc.version;
    const source = await resolve(doc, offset);
    if (
      source?.kind !== "dashboard" ||
      doc.isClosed ||
      doc.version !== version ||
      !source.current()
    )
      return;
    const card = cardAt(source.text, offset - source.start);
    if (card) return { source, card };
  }

  async function run(operation: Operation, target?: Target) {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    if (
      target &&
      (doc.uri.toString() !== target.uri || doc.version !== target.version)
    )
      return;
    const offset = target?.offset ?? doc.offsetAt(editor.selection.active);
    const found = await locate(doc, offset);
    if (editor !== window.activeTextEditor) return;
    if (!found || !found.card.operations.includes(operation)) {
      void window.showInformationMessage(
        "Place the cursor on a card in a managed dashboard where this action is available.",
      );
      return;
    }
    const { source, card } = found;
    if (!source.current()) return;
    if (operation === "copy") {
      const yaml = card.copy();
      if (yaml) return env.clipboard.writeText(yaml);
    } else {
      const change = card.edit(operation);
      if (change) {
        const position = (index: number) =>
          doc.positionAt(source.start + index);
        const range = new Range(position(change.start), position(change.end));
        if (
          await editor.edit((builder) => builder.replace(range, change.text))
        ) {
          const cursor = position(change.cursor);
          editor.selection = new Selection(cursor, cursor);
          return;
        }
      }
    }
    void window.showWarningMessage(
      "Spook couldn’t preserve this card’s YAML. The document was left unchanged.",
    );
  }

  const kind = CodeActionKind.RefactorRewrite;
  const provider = languages.registerCodeActionsProvider(
    { scheme: "spook" },
    {
      async provideCodeActions(doc, range, context, token) {
        if (context.only && !context.only.intersects(kind)) return;
        const offset = doc.offsetAt(range.start);
        const found = await locate(doc, offset);
        if (!found || token.isCancellationRequested) return;
        const target: Target = {
          uri: doc.uri.toString(),
          version: doc.version,
          offset,
        };
        return found.card.operations.map((operation) => {
          const [command, title] = actions[operation];
          const action = new CodeAction(title, kind);
          action.command = { command, title, arguments: [target] };
          return action;
        });
      },
    },
    { providedCodeActionKinds: [kind] },
  );
  const registrations = (Object.keys(actions) as Operation[]).map((operation) =>
    commands.registerCommand(actions[operation][0], (target?: Target) =>
      run(operation, target),
    ),
  );
  return Disposable.from(provider, ...registrations);
}
