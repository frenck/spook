import { t } from "../../../i18n.ts";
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
  workspace,
  type TextDocument,
} from "vscode";
import { cardTransfer } from "./transfer.ts";
import type { registerDashboardReview } from "./review.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import { cardAt } from "./cards.ts";

const actions = {
  moveTo: ["spook.moveDashboardCardTo", "Move Card To…"],
  copyTo: ["spook.copyDashboardCardTo", "Copy Card To…"],
  duplicate: ["spook.duplicateDashboardCard", "Duplicate Card"],
  up: ["spook.moveDashboardCardUp", "Move Card Up"],
  down: ["spook.moveDashboardCardDown", "Move Card Down"],
  copy: ["spook.copyDashboardCardYaml", "Copy Card YAML"],
} as const;

type Action = keyof typeof actions;
type Target = { uri: string; version: number; offset: number };

export function registerDashboardEditing(
  resolve: ResolveSource,
  review: ReturnType<typeof registerDashboardReview>,
): Disposable {
  async function locate(doc: TextDocument, offset: number) {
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
    if (!card) return;
    const transfer = cardTransfer(source.text, offset - source.start, card);
    const available: Action[] = [...card.operations];
    if (transfer?.destinations.length) {
      if (transfer.canMove) available.push("moveTo");
      available.push("copyTo");
    }
    return { source, card, transfer, available };
  }

  async function run(operation: Action, target?: Target) {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    if (
      target &&
      (doc.uri.toString() !== target.uri || doc.version !== target.version)
    )
      return;
    const offset = target?.offset ?? doc.offsetAt(editor.selection.active);
    const version = doc.version;
    const found = await locate(doc, offset);
    if (
      editor !== window.activeTextEditor ||
      doc.isClosed ||
      doc.version !== version
    )
      return;
    if (!found || !found.available.includes(operation)) {
      void window.showInformationMessage(
        found && (operation === "moveTo" || operation === "copyTo")
          ? t(
              "This card has no compatible destination for that change. Check the other views and sections.",
            )
          : t(
              "Place the cursor on a card in a Home Assistant dashboard where this action is available.",
            ),
      );
      return;
    }
    const { source, card } = found;
    const valid = () =>
      !doc.isClosed && version === doc.version && source.current();
    if (!valid()) return;
    if (operation === "copy") {
      const yaml = card.copy();
      if (yaml) return env.clipboard.writeText(yaml);
    }
    let change:
      { start: number; end: number; text: string; cursor: number } | undefined;
    let title: string | undefined;
    if (operation === "moveTo" || operation === "copyTo") {
      const { transfer } = found;
      if (!transfer) return;
      const copy = operation === "copyTo";
      const choice = await window.showQuickPick(
        transfer.destinations.map(({ label, detail }, index) => ({
          label: label.replaceAll("$(", "\\$("),
          detail: detail.replaceAll("$(", "\\$("),
          index,
        })),
        {
          title: t(actions[operation][1]),
          placeHolder: t("Choose a view or section to review the change"),
          matchOnDetail: true,
        },
      );
      if (!choice || !valid() || window.activeTextEditor !== editor) return;
      const result = transfer.change(choice.index, copy);
      if (result) {
        title = copy ? t("Copy Dashboard Card") : t("Move Dashboard Card");
        change = { start: 0, end: source.text.length, ...result };
      }
    } else if (operation !== "copy") {
      change = card.edit(operation);
      if (
        workspace
          .getConfiguration("spook.dashboards")
          .get("reviewCardEdits", false)
      )
        title = t(actions[operation][1]);
    }
    if (change) {
      const { start, end, text, cursor } = change;
      const position = (index: number) => doc.positionAt(source.start + index);
      if (title) {
        const before = doc.getText();
        if (
          before.slice(source.start, source.start + source.text.length) !==
          source.text
        )
          return;
        const next =
          before.slice(0, source.start + start) +
          text +
          before.slice(source.start + end);
        if (
          !(await review(editor, title, next, valid)) ||
          !valid() ||
          doc.getText() !== before
        )
          return;
      }
      const active = window.activeTextEditor;
      if (active?.document !== doc || !valid()) return;
      const range = new Range(position(start), position(end));
      if (await active.edit((builder) => builder.replace(range, text))) {
        const at = position(cursor);
        active.selection = new Selection(at, at);
        if (title) active.revealRange(active.selection);
        return;
      }
    }
    void window.showWarningMessage(
      t(
        "Spook couldn’t preserve this card’s YAML. The document was left unchanged.",
      ),
    );
  }

  const kind = CodeActionKind.RefactorRewrite;
  const provider = languages.registerCodeActionsProvider(
    yamlSelector,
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
        return found.available.map((operation) => {
          const [command, label] = actions[operation];
          const title = t(label);
          const action = new CodeAction(title, kind);
          action.command = { command, title, arguments: [target] };
          return action;
        });
      },
    },
    { providedCodeActionKinds: [kind] },
  );
  const registrations = (Object.keys(actions) as Action[]).map((operation) =>
    commands.registerCommand(actions[operation][0], (target?: Target) =>
      run(operation, target),
    ),
  );
  return Disposable.from(provider, ...registrations);
}
