import {
  CodeAction,
  type CodeActionContext,
  CodeActionKind,
  Diagnostic,
  DiagnosticSeverity,
  languages,
  type Range,
  type TextDocument,
  type Uri,
  WorkspaceEdit,
} from "vscode";

import { t } from "../../i18n.ts";
import type { Draft } from "../drafts/draft.ts";
import { sayMissing } from "../targets/ignore/missing.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { validatedStateEdit } from "./state-edit.ts";
import type { checkTemplates } from "./template-check.ts";

const severity = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
};

// A piece of a document that the home checks by itself.
export type Scope = { kind: Draft["kind"]; text: string; start: number };
export type Finding = Awaited<ReturnType<typeof checkTemplates>>[number] & {
  scope: Scope;
};

type CheckedDocument = {
  draft?: Draft;
  current: () => boolean;
  // The problems that a Quick Fix can change.
  candidates: Map<Diagnostic, Finding>;
};

function problemsOf(doc: TextDocument, findings: Finding[]) {
  const candidates = new Map<Diagnostic, Finding>();
  const items = findings.map((finding) => {
    const { message, renamed, severity: level } = finding;
    const item = new Diagnostic(
      rangeOf(doc, finding),
      message,
      severity[level],
    );
    item.source = "Spook templates";
    if (finding.missing) sayMissing(item, finding.missing);
    if (renamed) item.code = "template.renamed";
    if (finding.stateFix) {
      item.code = "template.state";
      candidates.set(item, finding);
    }
    return item;
  });
  return { items, candidates };
}

// Local checks may arrive first or last, or be disabled independently.
// Keep the diagnostic with the Quick Fix only at the identical span.
function withoutLocal(
  doc: TextDocument,
  items: Diagnostic[],
  findings: Finding[],
) {
  const local = new Set<string>();
  for (const { source, code, range } of languages.getDiagnostics(doc.uri)) {
    if (
      source !== "Spook" ||
      (code !== "action.unknown" && code !== "target.missing")
    )
      continue;
    local.add(
      [code, doc.offsetAt(range.start), doc.offsetAt(range.end)].join(":"),
    );
  }
  return items.filter((_, index) => {
    const { localCode, start, end } = findings[index];
    return !localCode || !local.has([localCode, start, end].join(":"));
  });
}

// Changes a state that the entity does not have, directly or after a look.
function stateFixes(doc: TextDocument, issue: Diagnostic, finding: Finding) {
  const { scope, stateFix } = finding;
  const edit = validatedStateEdit(scope.text, scope.kind, {
    ...finding,
    start: finding.start - scope.start,
    end: finding.end - scope.start,
  });
  if (!edit || !stateFix) return;
  const { state } = stateFix;
  return [false, true].map((review) => {
    const fix = new CodeAction(
      review
        ? t("Review “{0}” → “{1}”…", state, edit.text)
        : t("Change “{0}” to “{1}”", state, edit.text),
      CodeActionKind.QuickFix,
    );
    fix.diagnostics = [issue];
    fix.edit = new WorkspaceEdit();
    fix.edit.replace(
      doc.uri,
      issue.range,
      edit.text,
      review
        ? { label: `${state} → ${edit.text}`, needsConfirmation: true }
        : undefined,
    );
    return fix;
  });
}

const isSame = (one: Diagnostic, other: Diagnostic) =>
  one.source === other.source &&
  one.code === other.code &&
  one.message === other.message &&
  one.range.isEqual(other.range);

// What the home last found in the templates of each document. It stays until
// a next check replaces it, or until its text changes.
export class TemplateFindings {
  private readonly issues = calmProblems("spook-templates");
  private checked = new WeakMap<TextDocument, CheckedDocument>();
  private readonly publishers = new Map<string, () => void>();

  has(doc: TextDocument) {
    return this.checked.has(doc);
  }

  isCurrent(doc: TextDocument) {
    return !!this.checked.get(doc)?.current();
  }

  show(
    doc: TextDocument,
    findings: Finding[],
    { draft, current }: Pick<CheckedDocument, "draft" | "current">,
  ) {
    const { items, candidates } = problemsOf(doc, findings);
    // A retry supersedes pending requests immediately, but the previous
    // findings stay current until a successful check replaces them.
    const published = () =>
      current() && this.checked.get(doc)?.candidates === candidates;
    this.checked.set(doc, { draft, current: published, candidates });

    const key = doc.uri.toString();
    this.publishers.delete(key);
    if (!findings.some((finding) => finding.localCode)) {
      this.issues.set(doc.uri, items);
      return;
    }
    let shown: Diagnostic[] | undefined;
    const publish = () => {
      if (!published()) return;
      const next = withoutLocal(doc, items, findings);
      if (
        shown?.length === next.length &&
        shown.every((item, i) => next[i] === item)
      )
        return;
      shown = next;
      this.issues.set(doc.uri, next);
    };
    this.publishers.set(key, publish);
    publish();
  }

  // The local checks changed what they show in these documents.
  localChanged(uris: readonly Uri[]) {
    if (!this.publishers.size) return;
    for (const uri of uris) this.publishers.get(uri.toString())?.();
  }

  fixes(doc: TextDocument, range: Range, context: CodeActionContext) {
    const checked = this.checked.get(doc);
    if (
      !checked?.candidates.size ||
      !checked.current() ||
      checked.draft?.busy ||
      checked.draft?.accessIssue
    )
      return;
    for (const [issue, finding] of checked.candidates)
      if (
        issue.range.intersection(range) &&
        context.diagnostics.some((item) => isSame(item, issue))
      )
        return stateFixes(doc, issue, finding);
  }

  // The problems stay on screen, but nothing can be done with them anymore.
  outdate(doc: TextDocument) {
    this.publishers.delete(doc.uri.toString());
    this.checked.delete(doc);
  }

  hide(doc: TextDocument) {
    this.issues.delete(doc.uri);
  }

  clear() {
    this.checked = new WeakMap();
    this.publishers.clear();
    this.issues.clear();
  }

  dispose() {
    this.publishers.clear();
    this.issues.dispose();
  }
}
