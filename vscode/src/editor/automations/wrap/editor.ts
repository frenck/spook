import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  commands,
  Disposable,
  languages,
  Range,
  SnippetString,
  SnippetTextEdit,
  ViewColumn,
  window,
  WorkspaceEdit,
  type TextDocument,
} from "vscode";
import { t } from "../../../i18n.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import { checkSectionEdit } from "../../configuration/sections.ts";
import type { Draft } from "../../drafts/draft.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import {
  movedToScript,
  scriptId,
  scriptInputs,
  type Reason,
} from "./script.ts";
import { selectedSteps, wrapSteps, type Block } from "./steps.ts";

const extractCommand = "spook.moveStepsToScript";

function blockTitle(block: Block) {
  switch (block) {
    case "if":
      return t("Wrap in if / then");
    case "choose":
      return t("Wrap in choose");
    case "parallel":
      return t("Run in parallel");
  }
}

function explain({ names, why }: Reason) {
  const list = names.join(", ");
  switch (why) {
    case "stop":
      return t(
        "These steps use {0}, which only works from their current place.",
        list,
      );
    case "result":
      return t("Later steps still need {0} from these steps.", list);
    case "runtime":
      return t("A script cannot receive {0} from these steps.", list);
  }
}

// Refactorings for the selected steps, or for the step at the cursor.
export function registerStepWrapping(
  resolve: ResolveSource,
  lookup: (uri: TextDocument["uri"]) => Draft | undefined,
  openNew: DraftFiles["openNew"],
) {
  async function read(doc: TextDocument, selection: Range) {
    const start = doc.offsetAt(selection.start);
    const source = await resolve(doc, start);
    if (!source?.current()) return;
    // Whole lines end at the start of the next one, which is not selected.
    const picked = doc.getText(selection);
    const lead = picked.trim() ? picked.search(/\S/) : 0;
    const from = start - source.start + lead;
    const to = start - source.start + picked.trimEnd().length;
    const steps = selectedSteps(source.text, source.kind, from, to);
    if (steps) return { source, steps };
  }

  const actions = languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, range, context, token) {
        const kinds = [
          CodeActionKind.RefactorRewrite,
          CodeActionKind.RefactorExtract,
        ];
        const { only } = context;
        if (
          context.triggerKind === CodeActionTriggerKind.Automatic ||
          (only && !kinds.some((kind) => only.contains(kind)))
        )
          return;
        const found = await read(doc, range);
        if (!found || token.isCancellationRequested) return;
        const { source, steps } = found;
        if (doc.uri.scheme !== "spook") {
          try {
            checkSectionEdit(doc, source);
          } catch {
            return;
          }
        }

        const span = new Range(
          doc.positionAt(source.start + steps.start),
          doc.positionAt(source.start + steps.end),
        );
        const blocks: Block[] = ["if", "choose"];
        // One step has nothing to run next to.
        if (steps.rows.length > 1) blocks.push("parallel");
        const result = blocks.map((block) => {
          const { head, tail, condition } = wrapSteps(steps, block);
          const action = new CodeAction(
            blockTitle(block),
            CodeActionKind.RefactorRewrite,
          );
          action.edit = new WorkspaceEdit();
          if (!condition) {
            action.edit.replace(doc.uri, span, head + tail);
            return action;
          }
          const snippet = new SnippetString()
            .appendText(head)
            .appendTabstop(0)
            .appendText(tail);
          const edit = SnippetTextEdit.replace(span, snippet);
          edit.keepWhitespace = true;
          action.edit.set(doc.uri, [edit]);
          action.command = {
            command: "editor.action.triggerSuggest",
            title: t("Suggest values"),
          };
          return action;
        });

        // A new script needs a home to be published to.
        if (doc.uri.scheme === "spook" && source.data) {
          const action = new CodeAction(
            t("Move to a new script…"),
            CodeActionKind.RefactorExtract,
          );
          action.command = {
            command: extractCommand,
            title: action.title,
            arguments: [doc, range],
          };
          result.push(action);
        }
        return result.filter(({ kind }) => !only || only.contains(kind!));
      },
    },
    {
      providedCodeActionKinds: [
        CodeActionKind.RefactorRewrite,
        CodeActionKind.RefactorExtract,
      ],
    },
  );

  const extract = commands.registerCommand(
    extractCommand,
    async (doc?: TextDocument, selection?: Range) => {
      const editor = window.activeTextEditor;
      const draft = doc && lookup(doc.uri);
      if (!draft || !selection || editor?.document !== doc) return;
      const found = await read(doc, selection);
      if (!found) return;
      const { source, steps } = found;
      if (!source.data || !source.kind) return;
      const plan = scriptInputs(source.text, source.kind, steps);
      if ("why" in plan) {
        void window.showInformationMessage(explain(plan));
        return;
      }

      const catalog = await source.data.actions().catch(() => undefined);
      const name = await window.showInputBox({
        title: t("Move to a new script"),
        prompt: t("Name of the script"),
        validateInput(value) {
          if (!value.trim()) return;
          const id = scriptId(value.trim());
          if (!id) return t("Use letters, digits and spaces.");
          if (catalog?.known?.has("script." + id))
            return t("{0} exists already.", "script." + id);
        },
      });
      const id = name && scriptId(name.trim());
      if (!id || catalog?.known?.has("script." + id)) return;
      if (!source.current() || window.activeTextEditor !== editor) {
        void window.showInformationMessage(
          t("The draft changed. Select the steps again."),
        );
        return;
      }

      const { script, call } = movedToScript(
        steps,
        name.trim(),
        id,
        plan.inputs,
      );
      const span = new Range(
        doc.positionAt(source.start + steps.start),
        doc.positionAt(source.start + steps.end),
      );
      // Only take the steps away once they are safe in their new draft.
      const created = await openNew(
        draft.home,
        "script",
        script,
        name.trim(),
        undefined,
        id,
      );
      const replaced =
        source.current() &&
        (await editor.edit((edit) => edit.replace(span, call)));
      await window.showTextDocument(created, {
        preview: false,
        viewColumn: ViewColumn.Beside,
      });
      void window.showInformationMessage(
        replaced
          ? t(
              "{0} is a draft too. Save the draft that calls it, and Spook saves both.",
              "script." + id,
            )
          : t("The steps are still in the other draft, because it changed."),
      );
    },
  );

  return Disposable.from(actions, extract);
}
