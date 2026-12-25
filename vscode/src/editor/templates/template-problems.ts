import {
  CodeAction,
  CodeActionKind,
  commands,
  Diagnostic,
  DiagnosticSeverity,
  type ExtensionContext,
  languages,
  type TextDocument,
  type Uri,
  window,
  workspace,
  WorkspaceEdit,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { countText, t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { messageOf } from "../../protocol/values.ts";
import { yamlSelector } from "../completion/source.ts";
import { checkSections } from "../configuration/check-sections.ts";
import { possibleCredential } from "../configuration/credentials.ts";
import { configurationYaml, type Section } from "../configuration/sections.ts";
import type { Draft } from "../drafts/draft.ts";
import { tellTooOld } from "../open-update.ts";
import { sayMissing } from "../targets/ignore/missing.ts";
import {
  calmProblems,
  showEveryProblem,
} from "../validation/calm/calm-problems.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { validatedStateEdit } from "./state-edit.ts";
import { checkTemplates } from "./template-check.ts";

const severity = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
};

type LinkedSource = { sections: Section[]; current(): boolean };
type Scope = { kind: Draft["kind"]; text: string; start: number };
type Finding = Awaited<ReturnType<typeof checkTemplates>>[number] & {
  scope: Scope;
};

// The home gets no more requests than this for one file.
const maxSections = 24;

// The findings as problems, and which of them a Quick Fix can change.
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

// For somebody who asked for the check.
function tellOutcome(scopes: number, findings: number) {
  if (scopes > maxSections)
    void window.showWarningMessage(
      t("Spook checked only the first 24 sections containing templates."),
    );
  else if (scopes)
    window.setStatusBarMessage(
      findings
        ? countText(
            findings,
            "Spook: {0} template finding in Problems",
            "Spook: {0} template findings in Problems",
          )
        : t("Spook: No template issues found"),
      4000,
    );
}

export function registerTemplateChecks(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  resolve?: (doc: TextDocument) => Promise<LinkedSource | undefined>,
) {
  const issues = calmProblems("spook-templates");
  const reconcile = new Map<string, () => void>();
  const pending = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  let fixes = new WeakMap<
    TextDocument,
    {
      draft?: Draft;
      current: () => boolean;
      candidates: Map<Diagnostic, Finding>;
    }
  >();
  const requests = new WeakMap<TextDocument, object>();
  let remote: Remote | undefined;
  let generation = 0;

  const file = (doc: TextDocument) =>
    !!resolve && doc.uri.scheme !== "spook" && /\.ya?ml$/i.test(doc.uri.path);
  const visible = (doc: TextDocument) =>
    window.visibleTextEditors.some((editor) => editor.document === doc);

  async function check(doc: TextDocument, explicit: boolean) {
    const home = remote;
    const draft = lookup(doc.uri);
    if (
      !workspace.isTrusted ||
      !home ||
      (draft ? draft.home !== home.home : !file(doc))
    ) {
      issues.delete(doc.uri);
      if (explicit)
        void window.showWarningMessage(
          t("Connect to the home that owns this draft to check templates."),
        );
      return;
    }
    if (!can(home, "template.check")) {
      if (explicit) void tellTooOld(home, "templates");
      return;
    }
    // The server cannot read an unfinished line either. What it said about the
    // other lines stays.
    if (!explicit && configurationYaml(doc).errors.length) return;

    const version = doc.version;
    const epoch = generation;
    const request = {};
    requests.set(doc, request);
    let source: LinkedSource | undefined;
    const current = () =>
      workspace.isTrusted &&
      (!source || source.current()) &&
      epoch === generation &&
      !doc.isClosed &&
      version === doc.version &&
      lookup(doc.uri) === draft &&
      remote === home;
    const latest = () => requests.get(doc) === request && current();

    try {
      let scopes: Scope[];
      if (draft) {
        const text = doc.getText();
        if (!explicit && possibleCredential(text))
          return issues.delete(doc.uri);
        scopes = [{ kind: draft.kind, text, start: 0 }];
      } else {
        source = await resolve?.(doc);
        if (!latest()) return;
        if (!source) {
          issues.delete(doc.uri);
          if (explicit)
            void window.showWarningMessage(
              t("Connect to the linked home to check templates."),
            );
          return;
        }
        scopes = checkSections(doc, source.sections).filter(({ text }) =>
          /\{[{%]/.test(text),
        );
      }
      if (!scopes.length && explicit) {
        void window.showInformationMessage(
          t("No supported automation or script templates in this file."),
        );
      }

      // Never send the containing configuration file. Stop between sections if
      // the file, connection or folder link changed.
      const findings: Finding[] = [];
      for (const scope of scopes.slice(0, maxSections)) {
        if (!latest() || (!draft && !explicit && !visible(doc))) return;
        const found = await checkTemplates(home.client, scope.text, scope.kind);
        if (!latest()) return;
        for (const finding of found) {
          findings.push({
            ...finding,
            scope,
            start: scope.start + finding.start,
            end: scope.start + finding.end,
          });
        }
      }

      const { items, candidates } = problemsOf(doc, findings);
      // A retry supersedes pending requests immediately, but the previous
      // findings stay current until a successful check replaces them.
      const published = () =>
        current() && fixes.get(doc)?.candidates === candidates;
      fixes.set(doc, { draft, current: published, candidates });

      const key = doc.uri.toString();
      reconcile.delete(key);
      if (findings.some((finding) => finding.localCode)) {
        let shown: Diagnostic[] | undefined;
        function publish() {
          if (!published()) return;
          const visible = withoutLocal(doc, items, findings);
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

      if (explicit) {
        showEveryProblem(doc.uri);
        tellOutcome(scopes.length, findings.length);
      }
    } catch (error) {
      // An answer about an earlier text cannot stand in for this one.
      if (latest() && !fixes.has(doc)) issues.delete(doc.uri);
      if (latest() && explicit)
        void window.showErrorMessage(
          messageOf(error, t("Could not check templates.")),
        );
    }
  }

  function cancel(doc: TextDocument) {
    clearTimeout(pending.get(doc));
    pending.delete(doc);
  }
  // Says whether a check is coming.
  function schedule(doc: TextDocument) {
    cancel(doc);
    if (
      !workspace.isTrusted ||
      !remote ||
      (file(doc) && !visible(doc)) ||
      !workspace.getConfiguration("spook.checks").get("askHome", true)
    )
      return false;
    pending.set(
      doc,
      setTimeout(() => {
        pending.delete(doc);
        void check(doc, false);
      }, 750),
    );
    return true;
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
      if (lookup(doc.uri) || file(doc)) schedule(doc);
  }
  function outdate(doc: TextDocument) {
    cancel(doc);
    requests.delete(doc);
    reconcile.delete(doc.uri.toString());
    fixes.delete(doc);
  }
  function forget(doc: TextDocument) {
    outdate(doc);
    issues.delete(doc.uri);
  }
  // Without a new check, nothing would ever correct the old findings.
  function recheck(doc: TextDocument) {
    outdate(doc);
    if (!schedule(doc)) issues.delete(doc.uri);
  }
  function refreshFiles() {
    if (!resolve) return;
    for (const doc of workspace.textDocuments) {
      if (!file(doc)) continue;
      const previous = fixes.get(doc);
      if (previous?.current()) continue;
      if (previous) recheck(doc);
      else schedule(doc);
    }
  }
  if (resolve)
    context.subscriptions.push(
      window.onDidChangeVisibleTextEditors(refreshFiles),
    );
  context.subscriptions.push(
    issues,
    languages.onDidChangeDiagnostics(({ uris }) => {
      if (reconcile.size)
        for (const uri of uris) reconcile.get(uri.toString())?.();
    }),
    languages.registerCodeActionsProvider(
      yamlSelector,
      {
        provideCodeActions(doc, range, context, token) {
          const source = fixes.get(doc);
          if (
            !source?.candidates.size ||
            !source.current() ||
            source.draft?.busy ||
            source.draft?.accessIssue ||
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
            const { scope } = finding;
            const edit = validatedStateEdit(scope.text, scope.kind, {
              ...finding,
              start: finding.start - scope.start,
              end: finding.end - scope.start,
            });
            if (!edit || !finding.stateFix) return;
            const { state } = finding.stateFix;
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
      if (!doc || (!lookup(doc.uri) && !file(doc))) return;
      cancel(doc);
      await check(doc, true);
    }),
    workspace.onDidOpenTextDocument((doc) => {
      if (lookup(doc.uri) || file(doc)) schedule(doc);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length || (!lookup(document.uri) && !file(document)))
        return;
      recheck(document);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === "spook" || file(doc)) forget(doc);
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks.askHome")) refresh();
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
  return Object.assign(
    (next?: Remote) => {
      remote = next;
      refresh();
    },
    { refreshFiles },
  );
}
