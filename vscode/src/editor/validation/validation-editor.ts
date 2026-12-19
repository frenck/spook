import {
  CodeAction,
  CodeActionKind,
  Diagnostic,
  DiagnosticSeverity,
  languages,
  Range,
  Selection,
  window,
  workspace,
  WorkspaceEdit,
  type CancellationToken,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";
import type { SyntaxFix } from "./modern-syntax.ts";
import { registerValidateOpen } from "./validate-open.ts";
import { diagnostics as localProblems } from "../yaml/diagnostics.ts";
import { validateDraft } from "./validation.ts";

const severity = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
};
type Reason = "manual" | "edit" | "rejected" | "batch";
type Span = { start: number; end: number };

function range(doc: TextDocument, span: Span) {
  return new Range(doc.positionAt(span.start), doc.positionAt(span.end));
}

function fixAction(doc: TextDocument, title: string, fixes: SyntaxFix[]) {
  const action = new CodeAction(title, CodeActionKind.QuickFix);
  action.edit = new WorkspaceEdit();
  for (const fix of fixes) {
    for (const edit of fix.changes)
      action.edit.replace(doc.uri, range(doc, edit), edit.text);
  }
  return action;
}

export function syntaxActions(
  doc: TextDocument,
  selection: Range,
  fixes: SyntaxFix[],
  target: "draft" | "file",
) {
  const actions = fixes
    .filter((fix) =>
      fix.findings.some((finding) =>
        range(doc, finding.span).intersection(selection),
      ),
    )
    .map((fix) => fixAction(doc, fix.title, [fix]));
  if (actions.length && fixes.length > 1)
    actions.push(
      fixAction(
        doc,
        `Update all ${fixes.length} legacy syntax uses in this ${target}`,
        fixes,
      ),
    );
  return actions;
}

export function registerValidation(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  current: () => Remote | undefined,
) {
  const diagnostics = languages.createDiagnosticCollection("spook.validation");
  const pending = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const requests = new WeakMap<TextDocument, object>();
  const suggestions = new WeakMap<TextDocument, SyntaxFix[]>();

  function clear(doc: TextDocument) {
    clearTimeout(pending.get(doc));
    pending.delete(doc);
    requests.delete(doc);
    suggestions.delete(doc);
    diagnostics.delete(doc.uri);
  }

  async function check(
    doc: TextDocument,
    draft: Draft,
    reason: Reason,
    cancellation?: CancellationToken,
  ) {
    const remote = current();
    if (!remote || remote.home !== draft.home)
      throw new Error("Connect to the home that owns this draft first.");
    clear(doc);
    const version = doc.version;
    const token = {};
    requests.set(doc, token);
    const active = () =>
      !cancellation?.isCancellationRequested &&
      requests.get(doc) === token &&
      !doc.isClosed &&
      version === doc.version &&
      remote === current() &&
      draft === lookup(doc.uri);
    try {
      const { findings, fixes, truncated } = await validateDraft(
        remote,
        draft,
        doc.getText(),
      );
      if (!active()) {
        if (reason === "rejected")
          throw new Error("The draft changed during validation.");
        return;
      }
      const issues = findings.map((finding) => {
        const item = new Diagnostic(
          range(doc, finding.span),
          finding.message,
          severity[finding.severity],
        );
        item.source = finding.severity === "error" ? "Home Assistant" : "Spook";
        item.code = finding.code;
        return item;
      });
      diagnostics.set(doc.uri, issues);
      suggestions.set(doc, fixes);
      if (reason === "edit" || reason === "batch")
        return { count: issues.length, truncated };
      const first =
        issues.find((item) => item.severity === DiagnosticSeverity.Error) ??
        issues[0];
      const editor = window.activeTextEditor;
      if (first && editor?.document === doc) {
        editor.selection = new Selection(first.range.start, first.range.end);
        editor.revealRange(first.range);
      }
      if (reason === "rejected") {
        void window.showErrorMessage(
          first?.severity === DiagnosticSeverity.Error
            ? "Not saved. " + first.message
            : "Home Assistant rejected the save. Your changes are still local.",
        );
      } else {
        const message = first
          ? `${issues.length}${truncated ? "+" : ""} validation ${issues.length === 1 ? "finding" : "findings"} in Problems`
          : "Draft passed validation";
        window.setStatusBarMessage("Spook: " + message, 5000);
      }
    } catch (error) {
      if (reason === "rejected") throw error;
      if (!active() || reason === "edit") return;
      // The local YAML provider already publishes syntax errors in Problems.
      const local = localProblems(doc.getText(), draft.kind);
      if (!local.length) throw error;
      if (reason === "manual") {
        const editor = window.activeTextEditor;
        if (editor?.document === doc) {
          const first = range(doc, local[0]);
          editor.selection = new Selection(first.start, first.end);
          editor.revealRange(first);
        }
        window.setStatusBarMessage(
          "Fix YAML errors in Problems before validating.",
          5000,
        );
      }
      return { count: local.length, truncated: false };
    }
  }

  function schedule(doc: TextDocument) {
    if (doc.uri.scheme !== "spook") return;
    clear(doc);
    const draft = lookup(doc.uri);
    const remote = current();
    if (
      !draft ||
      !remote ||
      draft.home !== remote.home ||
      !workspace.isTrusted ||
      !remote.client.result.capabilities.includes("editor.validate") ||
      !workspace.getConfiguration("spook.validation").get("checkOnEdit", false)
    )
      return;
    pending.set(
      doc,
      setTimeout(() => {
        pending.delete(doc);
        if (!doc.isClosed && current() === remote && lookup(doc.uri) === draft)
          void check(doc, draft, "edit");
      }, 1000),
    );
  }
  function refresh() {
    for (const doc of workspace.textDocuments)
      if (doc.uri.scheme === "spook") clear(doc);
  }

  context.subscriptions.push(
    diagnostics,
    registerValidateOpen(current, lookup, (doc, draft, token) =>
      check(doc, draft, "batch", token),
    ),
    languages.registerCodeActionsProvider(
      { scheme: "spook" },
      {
        provideCodeActions(doc, selection, context) {
          if (context.only && !context.only.contains(CodeActionKind.QuickFix))
            return;
          const fixes = suggestions.get(doc);
          if (!fixes?.length) return;
          return syntaxActions(doc, selection, fixes, "draft");
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) schedule(document);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === "spook") clear(doc);
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.validation.checkOnEdit")) refresh();
    }),
    {
      dispose() {
        for (const doc of pending.keys()) clear(doc);
      },
    },
  );
  return {
    refresh,
    manual: async (doc: TextDocument, draft: Draft) => {
      await check(doc, draft, "manual");
    },
    rejected: (doc: TextDocument, draft: Draft) =>
      check(doc, draft, "rejected"),
  };
}
