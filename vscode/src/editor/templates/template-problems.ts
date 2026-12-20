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
  const reconcile = new Map<string, () => void>();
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
      !doc.isClosed &&
      version === doc.version &&
      lookup(doc.uri) === draft &&
      remote === home;
    const latest = () => requests.get(doc) === request && current();
    try {
      const results = await checkTemplates(
        home.client,
        doc.getText(),
        draft.kind,
      );
      if (!latest()) return;
      const candidates = new Map<Diagnostic, Finding>();
      // A retry supersedes pending requests immediately, but the previous
      // findings stay current until a successful check replaces them.
      const published = () =>
        current() && fixes.get(doc)?.candidates === candidates;
      fixes.set(doc, { draft, current: published, candidates });
      const items = results.map((finding) => {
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
      });
      // Local checks may arrive first or last, or be disabled independently.
      // Keep the diagnostic with the Quick Fix only at the identical span.
      const key = doc.uri.toString();
      reconcile.delete(key);
      if (results.some((finding) => finding.localCode)) {
        let shown: Diagnostic[] | undefined;
        function publish() {
          if (!published()) return;
          const local = new Set<string>();
          for (const { source, code, range } of languages.getDiagnostics(
            doc.uri,
          )) {
            if (
              source !== "Spook" ||
              (code !== "action.unknown" && code !== "target.missing")
            )
              continue;
            local.add(
              [code, doc.offsetAt(range.start), doc.offsetAt(range.end)].join(
                ":",
              ),
            );
          }
          const visible = items.filter((_, index) => {
            const { localCode, start, end } = results[index];
            return !localCode || !local.has([localCode, start, end].join(":"));
          });
          if (
            shown?.length === visible.length &&
            shown.every((item, i) => visible[i] === item)
          )
            return;
          shown = visible;
          issues.set(doc.uri, visible);
        }
        reconcile.set(key, publish);
        publish();
      } else issues.set(doc.uri, items);
      if (explicit)
        window.setStatusBarMessage(
          results.length
            ? `Spook: ${results.length} template ${results.length === 1 ? "finding" : "findings"} in Problems`
            : "Spook: No template issues found",
          4000,
        );
    } catch (error) {
      if (latest() && explicit)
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
    reconcile.clear();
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
    languages.onDidChangeDiagnostics(({ uris }) => {
      if (reconcile.size)
        for (const uri of uris) reconcile.get(uri.toString())?.();
    }),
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
            const { state } = finding.stateFix;
            return [false, true].map((review) => {
              const fix = new CodeAction(
                review
                  ? `Review “${state}” → “${edit.text}”…`
                  : `Change “${state}” to “${edit.text}”`,
                CodeActionKind.QuickFix,
              );
              fix.diagnostics = [issue];
              fix.edit = new WorkspaceEdit();
              fix.edit.replace(
                doc.uri,
                issue.range,
                edit.text,
                review
                  ? {
                      label: `${state} → ${edit.text}`,
                      needsConfirmation: true,
                    }
                  : undefined,
              );
              return fix;
            });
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
      reconcile.delete(document.uri.toString());
      fixes.delete(document);
      issues.delete(document.uri);
      schedule(document);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme !== "spook") return;
      cancel(doc);
      requests.delete(doc);
      reconcile.delete(doc.uri.toString());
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
        reconcile.clear();
        for (const doc of pending.keys()) cancel(doc);
      },
    },
  );
  return (next?: Remote) => {
    remote = next;
    refresh();
  };
}
