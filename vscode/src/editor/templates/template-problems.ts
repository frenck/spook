import {
  CodeAction,
  CodeActionKind,
  WorkspaceEdit,
  commands,
  Diagnostic,
  DiagnosticSeverity,
  languages,
  Range,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";
import { validatedStateEdit } from "./state-edit.ts";
import { checkTemplates } from "./template-check.ts";

const severity = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
};

export function registerTemplateChecks(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
) {
  const issues = languages.createDiagnosticCollection("spook-templates");
  const pending = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  type Finding = Awaited<ReturnType<typeof checkTemplates>>[number];
  let fixes = new WeakMap<
    TextDocument,
    {
      draft: Draft;
      current: () => boolean;
      candidates: Map<Diagnostic, Finding>;
    }
  >();
  const requests = new WeakMap<TextDocument, object>();
  let remote: Remote | undefined;
  let generation = 0;

  async function check(doc: TextDocument, explicit: boolean) {
    const home = remote;
    const draft = lookup(doc.uri);
    if (!draft || !home || draft.home !== home.home) {
      if (explicit)
        void window.showWarningMessage(
          "Connect to the home that owns this draft to check templates.",
        );
      return;
    }
    if (!home.client.result.capabilities.includes("template.check")) {
      if (explicit)
        void window.showWarningMessage(
          "Update Spook and reconnect to check templates.",
        );
      return;
    }
    const version = doc.version;
    const epoch = generation;
    const request = {};
    requests.set(doc, request);
    const current = () =>
      epoch === generation &&
      requests.get(doc) === request &&
      !doc.isClosed &&
      version === doc.version &&
      lookup(doc.uri) === draft &&
      remote === home;
    try {
      const results = await checkTemplates(
        home.client,
        doc.getText(),
        draft.kind,
      );
      if (!current()) return;
      const candidates = new Map<Diagnostic, Finding>();
      fixes.set(doc, { draft, current, candidates });
      issues.set(
        doc.uri,
        results.map((finding) => {
          const { start, end, message, renamed, severity: level } = finding;
          const item = new Diagnostic(
            new Range(doc.positionAt(start), doc.positionAt(end)),
            message,
            severity[level],
          );
          item.source = "Spook templates";
          if (renamed) item.code = "template.renamed";
          if (finding.stateFix) {
            item.code = "template.state";
            candidates.set(item, finding);
          }
          return item;
        }),
      );
      if (explicit)
        window.setStatusBarMessage(
          results.length
            ? `Spook: ${results.length} template ${results.length === 1 ? "finding" : "findings"} in Problems`
            : "Spook: No template issues found",
          4000,
        );
    } catch (error) {
      if (current() && explicit)
        void window.showErrorMessage(
          error instanceof Error ? error.message : "Could not check templates.",
        );
    }
  }

  function cancel(doc: TextDocument) {
    clearTimeout(pending.get(doc));
    pending.delete(doc);
  }
  function schedule(doc: TextDocument) {
    cancel(doc);
    if (
      !workspace.isTrusted ||
      !remote ||
      !workspace.getConfiguration("spook.templates").get("checkOnEdit", false)
    )
      return;
    pending.set(
      doc,
      setTimeout(() => {
        pending.delete(doc);
        void check(doc, false);
      }, 750),
    );
  }
  function reset() {
    generation++;
    fixes = new WeakMap();
    issues.clear();
    for (const doc of pending.keys()) cancel(doc);
  }
  function refresh() {
    reset();
    for (const doc of workspace.textDocuments)
      if (lookup(doc.uri)) schedule(doc);
  }
  context.subscriptions.push(
    issues,
    languages.registerCodeActionsProvider(
      { scheme: "spook" },
      {
        provideCodeActions(doc, range, context, token) {
          const source = fixes.get(doc);
          if (
            !source?.candidates.size ||
            !source.current() ||
            source.draft.busy ||
            source.draft.accessIssue ||
            token.isCancellationRequested ||
            (context.only && !context.only.contains(CodeActionKind.QuickFix))
          )
            return;
          for (const [issue, finding] of source.candidates) {
            if (
              !issue.range.intersection(range) ||
              !context.diagnostics.some(
                (item) =>
                  item.source === issue.source &&
                  item.code === issue.code &&
                  item.message === issue.message &&
                  item.range.isEqual(issue.range),
              )
            )
              continue;
            const edit = validatedStateEdit(
              doc.getText(),
              source.draft.kind,
              finding,
            );
            if (!edit || !finding.stateFix) return;
            const fix = new CodeAction(
              `Change “${finding.stateFix.state}” to “${edit.text}”`,
              CodeActionKind.QuickFix,
            );
            fix.diagnostics = [issue];
            fix.edit = new WorkspaceEdit();
            fix.edit.replace(doc.uri, issue.range, edit.text);
            return [fix];
          }
          return;
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
    commands.registerCommand("spook.checkTemplates", async () => {
      const doc = window.activeTextEditor?.document;
      if (!doc || !lookup(doc.uri)) return;
      cancel(doc);
      await check(doc, true);
    }),
    workspace.onDidOpenTextDocument((doc) => {
      if (lookup(doc.uri)) schedule(doc);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length || !lookup(document.uri)) return;
      fixes.delete(document);
      issues.delete(document.uri);
      schedule(document);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme !== "spook") return;
      cancel(doc);
      requests.delete(doc);
      fixes.delete(doc);
      issues.delete(doc.uri);
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.templates.checkOnEdit")) refresh();
    }),
    workspace.onDidGrantWorkspaceTrust(refresh),
    {
      dispose: () => {
        generation++;
        for (const doc of pending.keys()) cancel(doc);
      },
    },
  );
  return (next?: Remote) => {
    remote = next;
    refresh();
  };
}
