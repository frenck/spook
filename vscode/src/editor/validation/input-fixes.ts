import { t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import { selectorProblems } from "../configuration/blueprints/selector-problems.ts";
import { durationProblems } from "./duration.ts";
import {
  localScriptInputProblems,
  scriptInputProblems,
} from "../scripts/input-check.ts";
import { scriptInputEdit } from "../scripts/input-edit.ts";
import { callProblems } from "../templates/calls/problems.ts";
import { checkCapabilities } from "./capabilities/check.ts";
import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  languages,
  Range,
  SnippetString,
  SnippetTextEdit,
  WorkspaceEdit,
  type Diagnostic,
  type TextDocument,
} from "vscode";
import { yamlSelector, type ResolveSource } from "../completion/source.ts";
import {
  configurationInputProblems,
  inputProblems,
  schemasFor,
} from "./input-problems.ts";
import { blueprintIssues } from "../blueprints/issues.ts";
import { instanceCatalog } from "../blueprints/instance.ts";
import { checkActions, responseEdit } from "./action-issues.ts";
import { checkSectionEdit } from "../configuration/sections.ts";
import { requiredInputs } from "./required-inputs.ts";

function inputAdditions(
  doc: TextDocument,
  span: Range,
  text: string,
  title: string,
  reviewTitle: string,
  diagnostic: Diagnostic,
) {
  return [title, reviewTitle].map((name, index) => {
    const action = new CodeAction(name, CodeActionKind.QuickFix);
    action.diagnostics = [diagnostic];
    action.edit = new WorkspaceEdit();
    action.edit.replace(
      doc.uri,
      span,
      text,
      index === 1 ? { label: title, needsConfirmation: true } : undefined,
    );
    return action;
  });
}

function replacementFixes(
  doc: TextDocument,
  span: Range,
  replacements: string[],
  diagnostic?: Diagnostic,
) {
  const before = display(doc.getText(span));
  // Keep the direct choices together and in their original order.
  return [false, true].flatMap((review) =>
    replacements.map((replacement) => {
      const after = display(replacement);
      const fix = new CodeAction(
        review
          ? t("Review “{0}” → “{1}”…", before, after)
          : t("Replace “{0}” with “{1}”", before, after),
        CodeActionKind.QuickFix,
      );
      if (diagnostic) fix.diagnostics = [diagnostic];
      fix.edit = new WorkspaceEdit();
      fix.edit.replace(
        doc.uri,
        span,
        replacement,
        review
          ? { label: `${before} → ${after}`, needsConfirmation: true }
          : undefined,
      );
      return fix;
    }),
  );
}

export function registerInputFixes(resolve: ResolveSource) {
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, range, context, token) {
        if (context.only && !context.only.contains(CodeActionKind.QuickFix))
          return;
        const cursor = doc.offsetAt(range.start);
        const source = await resolve(doc, cursor);
        if (!source?.kind || source.kind === "scene") return;
        const { data, text, kind, start: base } = source;
        const dashboard = kind === "dashboard";
        const offset = cursor - base;
        const local = doc.uri.scheme !== "spook";
        const cancelled = () =>
          token.isCancellationRequested || !source.current();
        if (cancelled()) return;
        if (
          kind === "script" &&
          context.diagnostics.some((d) => d.code === "script.selector")
        ) {
          for (const issue of selectorProblems(text, "script")) {
            if (
              !issue.replacements?.length ||
              offset < issue.start ||
              offset > issue.end
            )
              continue;
            const span = new Range(
              doc.positionAt(base + issue.start),
              doc.positionAt(base + issue.end),
            );
            const diagnostic = context.diagnostics.find(
              (d) =>
                d.source === "Spook" &&
                d.code === issue.code &&
                d.range.isEqual(span) &&
                d.message === issue.message,
            );
            if (!diagnostic) continue;
            if (local) {
              try {
                checkSectionEdit(doc, { start: base, text });
              } catch {
                return;
              }
            }
            return replacementFixes(doc, span, issue.replacements, diagnostic);
          }
        }
        const unit = context.diagnostics.find(
          (issue) =>
            issue.source === "Spook" &&
            issue.code === "duration.unit" &&
            issue.range.contains(range.start),
        );
        if (unit) {
          const section = { kind, text, start: base, end: base + text.length };
          const problem = durationProblems(section).find(
            (p) => p.start <= offset && offset <= p.end,
          );
          if (!problem?.replacement) return;
          if (local) {
            try {
              checkSectionEdit(doc, { start: base, text });
            } catch {
              return;
            }
          }
          const span = new Range(
            doc.positionAt(base + problem.start),
            doc.positionAt(base + problem.end),
          );
          return replacementFixes(doc, span, [problem.replacement], unit);
        }
        if (
          data &&
          context.diagnostics.some(
            (issue) =>
              issue.source === "Spook" &&
              issue.code === "template.call.keyword" &&
              issue.range.contains(range.start),
          )
        ) {
          const problems = await callProblems(
            [{ text, kind, start: base, end: base + text.length }],
            data,
            cancelled,
          ).catch(() => []);
          if (cancelled()) return;
          const problem = problems.find(
            (p) => p.replacement && p.start <= cursor && cursor <= p.end,
          );
          if (!problem?.replacement) return;
          const span = new Range(
            doc.positionAt(problem.start),
            doc.positionAt(problem.end),
          );
          return replacementFixes(doc, span, [problem.replacement]);
        }
        const incompatible = context.diagnostics.find(
          (issue) =>
            issue.source === "Spook" &&
            issue.code === "action.target" &&
            issue.range.contains(range.start),
        );
        if (data && incompatible) {
          const title = t("Choose a compatible entity…");
          const action = new CodeAction(title, CodeActionKind.QuickFix);
          action.command = {
            command: "spook.chooseActionTarget",
            title,
            arguments: [
              doc.uri,
              doc.version,
              doc.offsetAt(incompatible.range.start),
            ],
          };
          return [action];
        }
        const blueprintIssue = context.diagnostics.find(
          (issue) =>
            issue.source === "Spook" &&
            issue.code === "blueprint.missing_input" &&
            issue.range.contains(range.start),
        );
        if (
          data &&
          !dashboard &&
          !local &&
          text.includes("use_blueprint") &&
          blueprintIssue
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
          return inputAdditions(
            doc,
            new Range(
              doc.positionAt(base + fix.start),
              doc.positionAt(base + fix.end),
            ),
            fix.text,
            fix.title,
            t("Review missing blueprint inputs…"),
            blueprintIssue,
          );
        }
        const scriptIssue = context.diagnostics.find(
          (issue) =>
            issue.source === "Spook" &&
            (issue.code === "script.missing_input" ||
              issue.code === "script.input_typo") &&
            issue.range.contains(range.start),
        );
        if (scriptIssue) {
          const section = { kind, text, start: base, end: base + text.length };
          const check = data
            ? scriptInputProblems([section], data, cancelled)
            : local && source.readScript && !dashboard
              ? localScriptInputProblems(
                  [section],
                  source.readScript,
                  cancelled,
                )
              : undefined;
          if (!check) return;
          const issues = await check.catch(() => []);
          if (cancelled()) return;
          const issue = issues.find(
            (item) =>
              item.code === scriptIssue.code &&
              item.start <= cursor &&
              cursor <= item.end,
          );
          if (!issue) return;
          if (local) {
            try {
              checkSectionEdit(doc, section);
            } catch {
              return;
            }
          }
          const edit = issue.missing
            ? scriptInputEdit(section, issue.start, issue.missing)
            : issue.replacement
              ? { start: issue.start, end: issue.end, text: issue.replacement }
              : undefined;
          if (!edit) return;
          const span = new Range(
            doc.positionAt(edit.start),
            doc.positionAt(edit.end),
          );
          if (!issue.missing)
            return replacementFixes(doc, span, [edit.text], scriptIssue);
          return inputAdditions(
            doc,
            span,
            edit.text,
            t("Add script inputs — {0}", issue.missing.join(", ")),
            t("Review missing script inputs…"),
            scriptIssue,
          );
        }
        if (!data) return;
        const response = context.diagnostics.find(
          (issue) =>
            issue.source === "Spook" &&
            (issue.code === "action.response_required" ||
              issue.code === "action.response_unsupported") &&
            issue.range.contains(range.start),
        );
        if (response && !dashboard) {
          const catalog = await data.actions().catch(() => undefined);
          if (cancelled() || !catalog?.known) return;
          const plan = responseEdit(
            { kind, text, start: 0, end: text.length },
            offset,
            String(response.code),
            catalog.services,
          );
          if (!plan) return;
          if (local) {
            try {
              checkSectionEdit(doc, { start: base, text });
            } catch {
              return;
            }
          }
          const fix = new CodeAction(plan.title, CodeActionKind.QuickFix);
          fix.diagnostics = [response];
          fix.edit = new WorkspaceEdit();
          const target = new Range(
            doc.positionAt(base + plan.start),
            doc.positionAt(base + plan.end),
          );
          if (plan.snippet) {
            const edit = SnippetTextEdit.replace(
              target,
              new SnippetString(plan.snippet),
            );
            edit.keepWhitespace = true;
            fix.edit.set(doc.uri, [edit]);
          } else {
            fix.edit.replace(doc.uri, target, plan.text);
          }
          const review = new CodeAction(
            plan.snippet
              ? t("Review addition of required response_variable…")
              : t("Review removal of unsupported response_variable…"),
            CodeActionKind.QuickFix,
          );
          review.diagnostics = [response];
          review.edit = new WorkspaceEdit();
          review.edit.replace(doc.uri, target, plan.text, {
            label: plan.title,
            needsConfirmation: true,
          });
          return [fix, review];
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
        const option = context.diagnostics.some(
          (issue) =>
            issue.source === "Spook" &&
            (issue.code === "action.option" ||
              issue.code === "condition.state") &&
            issue.range.contains(range.start),
        );
        const [plans, problems, unknown, support] = await Promise.all([
          requiredInputs(text, offset, data, local).catch(() => undefined),
          !checkValue
            ? []
            : local || dashboard
              ? configurationInputProblems([section], schema, cancelled, offset)
              : inputProblems(text, schema, cancelled, offset),
          unknownAction ? checkActions([section], data, cancelled) : [],
          option
            ? checkCapabilities([section], data, cancelled).catch(() => [])
            : [],
        ]);
        if (cancelled()) return;
        const matches = [
          ...unknown,
          ...support.filter(
            (issue) =>
              (issue.code === "action.option" ||
                issue.code === "condition.state") &&
              !problems.some((problem) => problem.start === issue.start),
          ),
        ].filter(({ start, end }) => start <= offset && offset <= end);
        if (
          local &&
          (plans ||
            matches.length ||
            (dashboard
              ? problems.length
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
            replacementFixes(
              doc,
              new Range(
                doc.positionAt(base + start),
                doc.positionAt(base + end),
              ),
              replacements,
            ),
        );
        for (const plan of plans ?? []) {
          const action = new CodeAction(
            t("Add missing required fields — {0}", plan.fields.join(", ")),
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
          actions.push(action);
        }
        return actions;
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
