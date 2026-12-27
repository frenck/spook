import {
  CodeAction,
  type CodeActionContext,
  CodeActionKind,
  CodeActionTriggerKind,
  type Disposable,
  languages,
  Range,
  type TextDocument,
  window,
  WorkspaceEdit,
} from "vscode";

import { t } from "../../../i18n.ts";
import { yamlSelector } from "../../completion/source.ts";
import { cachedAnalysis } from "../../configuration/sections.ts";
import { rangeOf } from "../ranges.ts";
import { type Form, rewrites } from "./plan.ts";
import { tabInLead, withoutTabs } from "./tabs.ts";

function title(form: Form) {
  switch (form) {
    case "literal":
      return t("Convert to a | text block");
    case "folded":
      return t("Convert to a > text block");
    case "quoted":
      return t("Convert to quoted text");
    case "lines":
      return t("Convert to separate lines");
  }
}

// The same version is asked for again whenever the cursor moves.
const fixes = cachedAnalysis(() => new Map<number, string | undefined>());

function replacedTabs(doc: TextDocument, tabSize: number) {
  const known = fixes(doc);
  if (!known.has(tabSize))
    known.set(tabSize, withoutTabs(doc.getText(), tabSize));
  return known.get(tabSize);
}

function tabFix(doc: TextDocument, selection: Range, only?: CodeActionKind) {
  // Look at the line first: this also runs whenever the cursor moves.
  const inTabs = tabInLead(doc.lineAt(selection.start.line).text);
  if (!inTabs || (only && !only.intersects(CodeActionKind.QuickFix))) return;

  const editor = window.visibleTextEditors.find(
    ({ document }) => document === doc,
  );
  const tabSize = Number(editor?.options.tabSize) || 2;
  const fixed = replacedTabs(doc, tabSize);
  if (fixed === undefined) return;

  const action = new CodeAction(
    t("Replace tabs with spaces"),
    CodeActionKind.QuickFix,
  );
  action.isPreferred = true;
  action.edit = new WorkspaceEdit();
  // Only the changed lines, so the cursor stays where it is.
  const before = doc.getText().split("\n");
  for (const [line, content] of fixed.split("\n").entries()) {
    if (content === before[line]) continue;
    const range = new Range(line, 0, line, before[line].length);
    action.edit.replace(doc.uri, range, content);
  }
  return action;
}

function conversions(
  doc: TextDocument,
  selection: Range,
  { triggerKind, only }: CodeActionContext,
) {
  const kind = CodeActionKind.RefactorRewrite;
  if (
    triggerKind === CodeActionTriggerKind.Automatic ||
    (only && !only.intersects(kind))
  )
    return [];

  const from = doc.offsetAt(selection.start);
  const to = doc.offsetAt(selection.end);
  return rewrites(doc.getText(), from, to).map(({ form, start, end, text }) => {
    const action = new CodeAction(title(form), kind);
    action.edit = new WorkspaceEdit();
    const range = rangeOf(doc, { start, end });
    action.edit.replace(doc.uri, range, text);
    return action;
  });
}

// Other ways to write the same YAML, and spaces where tabs do not work.
export function registerRewrites(
  recognized: (doc: TextDocument) => Promise<boolean>,
): Disposable {
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, selection, context, token) {
        const { version } = doc;
        if (!(await recognized(doc))) return;
        if (token.isCancellationRequested || doc.version !== version) return;
        const fix = tabFix(doc, selection, context.only);
        return [...(fix ? [fix] : []), ...conversions(doc, selection, context)];
      },
    },
    {
      providedCodeActionKinds: [
        CodeActionKind.QuickFix,
        CodeActionKind.RefactorRewrite,
      ],
    },
  );
}
