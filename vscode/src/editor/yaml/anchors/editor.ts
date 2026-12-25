import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  type Disposable,
  languages,
  Range,
  type TextDocument,
  WorkspaceEdit,
} from "vscode";

import { t } from "../../../i18n.ts";
import { yamlSelector } from "../../completion/source.ts";
import { cachedAnalysis } from "../../configuration/sections.ts";
import { expandAlias, expandAll } from "./expand.ts";
import { documentAnchors } from "./index.ts";
import { shareRepeated } from "./share.ts";

// One edit around everything that differs, so the rest of the file and its
// markers stay where they are.
function difference(doc: TextDocument, changed: string) {
  const text = doc.getText();
  let start = 0;
  const shortest = Math.min(text.length, changed.length);
  while (start < shortest && text[start] === changed[start]) start++;
  let same = 0;
  while (
    same < shortest - start &&
    text[text.length - 1 - same] === changed[changed.length - 1 - same]
  )
    same++;

  const edit = new WorkspaceEdit();
  const range = new Range(
    doc.positionAt(start),
    doc.positionAt(text.length - same),
  );
  edit.replace(doc.uri, range, changed.slice(start, changed.length - same));
  return edit;
}

// This is asked for again whenever the cursor moves.
const withoutAliases = cachedAnalysis((doc) => expandAll(doc.getText()));

// Home Assistant stores no anchors, so a draft is better off without them.
function draftFixes(doc: TextDocument, offset: number) {
  const kind = CodeActionKind.QuickFix;
  const found = [];
  const all = withoutAliases(doc);
  if (all !== undefined) {
    const action = new CodeAction(
      t("Replace all aliases and anchors with their content"),
      kind,
    );
    action.isPreferred = true;
    action.edit = difference(doc, all);
    found.push(action);
  }
  return [...found, ...oneAlias(doc, offset, kind)];
}

function oneAlias(doc: TextDocument, offset: number, kind: CodeActionKind) {
  const place = doc.uri.scheme === "spook" ? "draft" : "file";
  const expanded = expandAlias(doc.getText(), offset, place);
  if (!expanded) return [];
  const action = new CodeAction(
    t("Replace *{0} with its content", expanded.name),
    kind,
  );
  action.edit = difference(doc, expanded.text);
  return [action];
}

function unusedFix(doc: TextDocument, offset: number) {
  const text = doc.getText();
  const anchor = documentAnchors(doc).anchors.find(
    ({ start, end, uses }) =>
      !uses.length && start - 1 <= offset && offset <= end,
  );
  if (!anchor) return [];

  // Only this one: cut it out, with the space that went with it.
  const from = anchor.start - 1;
  const mark = text.slice(from, anchor.end);
  const lineStart = text.lastIndexOf("\n", from) + 1;
  const line = /^[^\r\n]*/.exec(text.slice(lineStart))![0];
  const before = line.slice(0, from - lineStart);
  const after = line.slice(before.length + mark.length);
  const action = new CodeAction(
    t("Remove unused anchor &{0}", anchor.name),
    CodeActionKind.QuickFix,
  );
  action.isPreferred = true;
  action.edit = difference(
    doc,
    text.slice(0, lineStart) +
      (after.trim() ? before + after.trimStart() : before.trimEnd() + after) +
      text.slice(lineStart + line.length),
  );
  return [action];
}

function share(doc: TextDocument, offset: number) {
  const shared = shareRepeated(doc.getText(), offset);
  if (!shared) return [];
  const action = new CodeAction(
    t("Reuse repeated YAML as *{0}", shared.name),
    CodeActionKind.RefactorExtract,
  );
  action.edit = difference(doc, shared.text);
  return [action];
}

// Write anchors and aliases out, or start using them.
export function registerAnchorEditing(
  recognized: (doc: TextDocument) => Promise<boolean>,
): Disposable {
  const kinds = [
    CodeActionKind.QuickFix,
    CodeActionKind.RefactorInline,
    CodeActionKind.RefactorExtract,
  ];
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, selection, { only, triggerKind }, token) {
        const wants = (kind: CodeActionKind) => !only || only.intersects(kind);
        const asked = triggerKind !== CodeActionTriggerKind.Automatic;
        const marked = /[&*]/.test(doc.lineAt(selection.start.line).text);
        // This also runs whenever the cursor moves.
        if (!marked && !asked) return;

        const { version } = doc;
        if (!(await recognized(doc))) return;
        if (token.isCancellationRequested || doc.version !== version) return;
        const offset = doc.offsetAt(selection.start);
        if (doc.uri.scheme === "spook")
          return marked && wants(CodeActionKind.QuickFix)
            ? draftFixes(doc, offset)
            : [];

        return [
          ...(marked && wants(CodeActionKind.QuickFix)
            ? unusedFix(doc, offset)
            : []),
          ...(marked && asked && wants(CodeActionKind.RefactorInline)
            ? oneAlias(doc, offset, CodeActionKind.RefactorInline)
            : []),
          ...(asked && wants(CodeActionKind.RefactorExtract)
            ? share(doc, offset)
            : []),
        ];
      },
    },
    { providedCodeActionKinds: kinds },
  );
}
