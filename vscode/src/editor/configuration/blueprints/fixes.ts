import {
  type CancellationToken,
  CodeAction,
  type CodeActionContext,
  CodeActionKind,
  CodeActionTriggerKind,
  type Diagnostic,
  type DocumentSelector,
  languages,
  SnippetString,
  SnippetTextEdit,
  type TextDocument,
  WorkspaceEdit,
} from "vscode";

import { t } from "../../../i18n.ts";
import { display } from "../../explore/inspection/attributes.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import { blueprintDomain } from "../paths.ts";
import type { ConfigurationProjects } from "../workspace.ts";
import { selectorProblems } from "./selector-problems.ts";
import { requiredInputs, resolveBlueprint } from "./usage.ts";

function quickFix(title: string, diagnostics: Diagnostic[]) {
  const action = new CodeAction(title, CodeActionKind.QuickFix);
  const edit = new WorkspaceEdit();
  action.diagnostics = diagnostics;
  action.edit = edit;
  return { action, edit };
}

// Another spelling for an option of a selector that Home Assistant does not
// know. Every fix comes first, then the ones that show the change before.
async function selectorFixes(
  projects: ConfigurationProjects,
  doc: TextDocument,
  { triggerKind }: CodeActionContext,
  diagnostics: Diagnostic[],
  token: CancellationToken,
) {
  const version = doc.version;
  const source = await projects.get(doc);
  if (
    !source?.current() ||
    doc.version !== version ||
    token.isCancellationRequested ||
    !blueprintDomain(source.path)
  )
    return;

  const fixes: CodeAction[] = [];
  const reviews: CodeAction[] = [];
  for (const problem of selectorProblems(doc.getText())) {
    if (!problem.replacements?.length) continue;
    const span = rangeOf(doc, problem);
    const diagnostic = diagnostics.find((item) => item.range.isEqual(span));
    if (!diagnostic) continue;
    const before = display(doc.getText(span));
    for (const replacement of problem.replacements) {
      const fix = quickFix(t("Replace “{0}” with “{1}”", before, replacement), [
        diagnostic,
      ]);
      fix.edit.replace(doc.uri, span, replacement);
      fixes.push(fix.action);

      if (triggerKind !== CodeActionTriggerKind.Invoke) continue;
      const review = quickFix(t("Review “{0}” → “{1}”…", before, replacement), [
        diagnostic,
      ]);
      review.edit.replace(doc.uri, span, replacement, {
        label: `${before} → ${replacement}`,
        needsConfirmation: true,
      });
      reviews.push(review.action);
    }
  }
  return [...fixes, ...reviews];
}

async function missingInputFixes(
  projects: ConfigurationProjects,
  doc: TextDocument,
  { triggerKind }: CodeActionContext,
  issues: Diagnostic[],
  token: CancellationToken,
) {
  const version = doc.version;
  const source = await projects.get(doc);
  const current = () =>
    source?.current() &&
    !token.isCancellationRequested &&
    !doc.isClosed &&
    version === doc.version;
  if (!source || !current()) return;
  const { range } = issues[0];
  const item = source.data
    .instanceIndex(source.path)
    ?.items.find((one) => rangeOf(doc, one.missingInputSpan).isEqual(range));
  if (!item || item.inputInclude !== undefined) return;
  const target = await resolveBlueprint(source, item);
  if (!current() || !target?.model) return;
  const plan = requiredInputs(
    doc.getText(),
    item,
    target.model,
    source.data.area(source.path),
  );
  if (!plan) return;

  const position = doc.positionAt(plan.offset);
  const diagnostics = issues.filter((issue) => issue.range.isEqual(range));
  const title = t(
    "Insert required blueprint inputs · {0}",
    display(plan.names.join(", ")),
  );
  const snippet = new SnippetString().appendText(plan.prefix);
  for (const field of plan.fields) snippet.appendText(field).appendTabstop();
  const insert = SnippetTextEdit.insert(position, snippet);
  insert.keepWhitespace = true;
  const fix = quickFix(title, diagnostics);
  fix.edit.set(doc.uri, [insert]);
  if (triggerKind !== CodeActionTriggerKind.Invoke) return [fix.action];

  // A reviewed workspace edit inserts the same YAML without snippet tab stops.
  const review = quickFix(t("Review missing blueprint inputs…"), diagnostics);
  review.edit.insert(doc.uri, position, plan.prefix + plan.fields.join(""), {
    label: title,
    needsConfirmation: true,
  });
  return [fix.action, review.action];
}

export function blueprintFixes(
  selector: DocumentSelector,
  projects: ConfigurationProjects,
) {
  return languages.registerCodeActionsProvider(
    selector,
    {
      provideCodeActions(doc, _range, request, token) {
        const withCode = (code: string) =>
          request.diagnostics.filter(
            (item) => item.source === "Spook" && item.code === code,
          );
        const selectors = withCode("blueprint.selector");
        if (selectors.length)
          return selectorFixes(projects, doc, request, selectors, token);
        const missing = withCode("missing-blueprint-input");
        if (missing.length)
          return missingInputFixes(projects, doc, request, missing, token);
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
