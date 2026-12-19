import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  languages,
  Range,
  SnippetString,
  SnippetTextEdit,
  WorkspaceEdit,
} from "vscode";
import { yamlSelector, type ResolveSource } from "../completion/source.ts";
import {
  configurationInputProblems,
  inputProblems,
  schemasFor,
} from "./input-problems.ts";
import { blueprintIssues } from "../blueprints/issues.ts";
import { instanceCatalog } from "../blueprints/instance.ts";
import { checkActions } from "./action-issues.ts";
import { checkSectionEdit } from "../configuration/sections.ts";
import { requiredInputs } from "./required-inputs.ts";

export function registerInputFixes(resolve: ResolveSource) {
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, range, context, token) {
        if (context.only && !context.only.contains(CodeActionKind.QuickFix))
          return;
        const cursor = doc.offsetAt(range.start);
        const source = await resolve(doc, cursor);
        if (!source?.data || !source.kind) return;
        const { data, text, kind, start: base } = source;
        const dashboard = kind === "dashboard";
        const offset = cursor - base;
        const local = doc.uri.scheme !== "spook";
        const cancelled = () =>
          token.isCancellationRequested || !source.current();
        if (cancelled()) return;
        if (
          !dashboard &&
          !local &&
          text.includes("use_blueprint") &&
          context.diagnostics.some(
            (issue) =>
              issue.source === "Spook" &&
              issue.code === "blueprint.missing_input",
          )
        ) {
          const installed = await instanceCatalog(text, kind, data).catch(
            () => [],
          );
          if (cancelled()) return;
          const fix = blueprintIssues(text, installed).find(
            (issue) =>
              issue.fix && issue.start <= offset && offset <= issue.end,
          )?.fix;
          if (!fix) return;
          const action = new CodeAction(fix.title, CodeActionKind.QuickFix);
          action.edit = new WorkspaceEdit();
          action.edit.replace(
            doc.uri,
            new Range(
              doc.positionAt(base + fix.start),
              doc.positionAt(base + fix.end),
            ),
            fix.text,
          );
          return [action];
        }
        const schema = schemasFor(data);
        const checkValue =
          context.triggerKind !== CodeActionTriggerKind.Automatic ||
          context.diagnostics.some(
            (issue) =>
              issue.source === "Spook" &&
              (issue.code === "input.value" ||
                issue.code === "action.field" ||
                issue.code === "trigger.field" ||
                issue.code === "condition.field"),
          );
        const unknownAction = context.diagnostics.some(
          (issue) =>
            issue.source === "Spook" &&
            issue.code === "action.unknown" &&
            issue.range.contains(range.start),
        );
        const section = { kind, text, start: 0, end: text.length };
        const [plan, problems, unknown] = await Promise.all([
          requiredInputs(text, offset, data, local).catch(() => undefined),
          !checkValue
            ? []
            : local || dashboard
              ? configurationInputProblems([section], schema, cancelled, offset)
              : inputProblems(text, schema, cancelled, offset),
          unknownAction ? checkActions([section], data, cancelled) : [],
        ]);
        if (cancelled()) return;
        const matches = unknown.filter(
          ({ start, end }) => start <= offset && offset <= end,
        );
        if (
          local &&
          (matches.length ||
            (dashboard
              ? plan || problems.length
              : problems.some((issue) => issue.code !== undefined)))
        ) {
          try {
            checkSectionEdit(doc, { start: base, text });
          } catch {
            return;
          }
        }
        const actions = [...problems, ...matches].flatMap(
          ({ start, end, replacements }) =>
            replacements.map((value) => {
              const fix = new CodeAction(
                "Replace with " + value,
                CodeActionKind.QuickFix,
              );
              fix.edit = new WorkspaceEdit();
              fix.edit.replace(
                doc.uri,
                new Range(
                  doc.positionAt(base + start),
                  doc.positionAt(base + end),
                ),
                value,
              );
              return fix;
            }),
        );
        if (!plan) return actions;

        const action = new CodeAction(
          "Add missing required fields — " + plan.fields.join(", "),
          CodeActionKind.QuickFix,
        );
        const edit = SnippetTextEdit.replace(
          new Range(
            doc.positionAt(base + plan.start),
            doc.positionAt(base + plan.end),
          ),
          new SnippetString(plan.snippet),
        );
        edit.keepWhitespace = true;
        action.edit = new WorkspaceEdit();
        action.edit.set(doc.uri, [edit]);
        return [...actions, action];
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
