import type { Diagnostic } from "vscode";
import {
  CodeActionKind,
  DiagnosticSeverity,
  type ExtensionContext,
  languages,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { suggestions as localFixes } from "../cleanup/analysis.ts";
import { possibleCredential } from "../configuration/credentials.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { diagnostics as localProblems } from "../yaml/diagnostics.ts";
import { rangeOf } from "../yaml/ranges.ts";
import {
  type CalmProblems,
  calmProblems,
  showEveryProblem,
} from "./calm/calm-problems.ts";
import { diagnosticFor, firstProblem, goTo } from "./home-findings.ts";
import { legacyKey, type SyntaxFix } from "./modern-syntax.ts";
import { checkAfterAsking } from "./needed.ts";
import { ScriptNotes } from "./script-notes.ts";
import { syntaxActions } from "./syntax-actions.ts";
import {
  type Batch,
  type CheckOutcome,
  registerValidateOpen,
} from "./validate-open.ts";
import { type Finding, NotLoaded, validateDraft } from "./validation.ts";

type Reason = "manual" | "edit" | "rejected" | "batch";
type Request = {
  remote: Remote;
  doc: TextDocument;
  draft: Draft;
  reason: Reason;
  // Whether the answer is still about what is in the editor.
  active: () => boolean;
};
type PublishedFindings = { issues: Diagnostic[]; truncated: boolean };

function tell(
  doc: TextDocument,
  reason: "manual" | "rejected",
  { issues, truncated }: PublishedFindings,
) {
  const first = firstProblem(issues);
  if (first) goTo(doc, first.range);

  if (reason === "rejected") {
    void window.showErrorMessage(
      first?.severity === DiagnosticSeverity.Error
        ? t("Not saved. {0}", first.message)
        : t("Home Assistant rejected the save. Your changes are still local."),
    );
    return;
  }

  const message = first
    ? t(
        issues.length === 1
          ? "{0} validation finding in Problems"
          : "{0} validation findings in Problems",
        String(issues.length) + (truncated ? "+" : ""),
      )
    : t("Draft passed validation");
  window.setStatusBarMessage("Spook: " + message, 5000);
}

// Which of the findings to show here, and which only to count: the local
// YAML checks can show the same warning at this exact key already.
function problemsFor(doc: TextDocument, draft: Draft, findings: Finding[]) {
  const legacy =
    draft.kind !== "dashboard" && findings.some((f) => legacyKey(f.code));
  const showLegacy =
    !legacy ||
    workspace.getConfiguration("spook.checks", doc.uri).get("oldSyntax", true);

  const shown = new Map<number, string>();
  if (legacy && showLegacy)
    for (const fix of localFixes(doc, draft.kind))
      for (const { span, code } of fix.findings) shown.set(span.start, code);

  const issues: Diagnostic[] = [];
  const published: Diagnostic[] = [];
  for (const finding of findings) {
    const error = finding.severity === "error";
    if (!error && !showLegacy && legacyKey(finding.code)) continue;

    const item = diagnosticFor(doc, finding);
    issues.push(item);
    if (error || shown.get(finding.span.start) !== finding.code)
      published.push(item);
  }
  return { issues, published };
}

// Asks the home about the drafts, a moment after the last change or when the
// person asks for it, and keeps what it said in Problems.
class DraftChecks {
  private readonly diagnostics: CalmProblems;
  private readonly pending = new Map<
    TextDocument,
    ReturnType<typeof setTimeout>
  >();
  private readonly requests = new WeakMap<TextDocument, object>();
  private readonly suggestions = new WeakMap<TextDocument, SyntaxFix[]>();
  readonly scriptNotes: ScriptNotes;
  private readonly lookup: (uri: Uri) => Draft | undefined;
  private readonly current: () => Remote | undefined;
  private readonly homeData?: (doc: TextDocument) => HomeData | undefined;

  constructor(
    diagnostics: CalmProblems,
    lookup: (uri: Uri) => Draft | undefined,
    current: () => Remote | undefined,
    homeData?: (doc: TextDocument) => HomeData | undefined,
  ) {
    this.diagnostics = diagnostics;
    this.lookup = lookup;
    this.current = current;
    this.homeData = homeData;
    this.scriptNotes = new ScriptNotes(diagnostics, lookup, current);
  }

  fixesFor(doc: TextDocument) {
    const draft = this.lookup(doc.uri);
    if (!draft) return;
    return draft.kind === "dashboard"
      ? this.suggestions.get(doc)
      : localFixes(doc, draft.kind);
  }

  private cancel(doc: TextDocument) {
    clearTimeout(this.pending.get(doc));
    this.pending.delete(doc);
    this.requests.delete(doc);
    this.scriptNotes.forget(doc);
    this.suggestions.delete(doc);
  }

  clear(doc: TextDocument) {
    this.cancel(doc);
    this.diagnostics.delete(doc.uri);
  }

  // Asks the home, and shows what it found in Problems. Nothing back means that
  // there is nothing to tell: the answer was no, or the draft moved on.
  private async askAndPublish(
    { remote, doc, draft, reason, active }: Request,
    approved?: string[],
  ): Promise<PublishedFindings | undefined> {
    const validate = (approved?: string[]) =>
      validateDraft(remote, draft, doc.getText(), approved);
    const checked =
      reason === "manual"
        ? await checkAfterAsking(draft.ref.id, validate, active)
        : await validate(approved);
    if (!checked) return;

    if (!active()) {
      // The person saving has to hear that this is not about the draft as it
      // is.
      if (reason === "rejected")
        throw new Error(t("The draft changed during validation."));
      return;
    }

    const { issues, published } = problemsFor(doc, draft, checked.findings);
    if (reason === "manual" || reason === "batch") {
      const data = this.homeData?.(doc);
      const notes = data
        ? await this.scriptNotes.find(doc, draft, data, active)
        : [];
      if (!active()) return;

      if (notes.length) {
        this.scriptNotes.follow(doc, published.slice(), notes);
        for (const { note } of notes) {
          issues.push(note);
          published.push(note);
        }
      }
    }

    this.diagnostics.set(doc.uri, published);
    if (draft.kind === "dashboard") this.suggestions.set(doc, checked.fixes);
    if (reason !== "edit") showEveryProblem(doc.uri);
    return { issues, truncated: checked.truncated };
  }

  async check(
    doc: TextDocument,
    draft: Draft,
    reason: Reason,
    batch?: Batch,
  ): Promise<CheckOutcome | undefined> {
    const remote = this.current();
    if (!remote || remote.home !== draft.home)
      throw new Error(t("Connect to the home that owns this draft first."));

    this.cancel(doc);
    if (
      reason === "edit" &&
      (!workspace.isTrusted || possibleCredential(doc.getText()))
    ) {
      this.diagnostics.delete(doc.uri);
      return;
    }

    const version = doc.version;
    const token = {};
    this.requests.set(doc, token);
    const active = () =>
      !batch?.cancelled() &&
      this.requests.get(doc) === token &&
      !doc.isClosed &&
      version === doc.version &&
      remote === this.current() &&
      draft === this.lookup(doc.uri);

    try {
      // Home Assistant sees the same mistake, and says less about it.
      const mistake = localProblems(doc.getText(), draft.kind).find(
        ({ code }) => code === "yaml.syntax",
      );
      if (mistake && reason === "rejected") {
        this.diagnostics.delete(doc.uri);
        showEveryProblem(doc.uri);
        void window.showErrorMessage(t("Not saved. {0}", mistake.message));
        return;
      }
      if (mistake) throw new Error(mistake.message);

      const found = await this.askAndPublish(
        { remote, doc, draft, reason, active },
        batch?.approved,
      );
      if (!found) return;

      if (reason === "manual" || reason === "rejected")
        tell(doc, reason, found);
      return { count: found.issues.length, truncated: found.truncated };
    } catch (error) {
      if (!active()) {
        if (reason === "rejected") throw error;
        return;
      }
      // All drafts are asked about together, after the others were checked.
      if (reason === "batch" && error instanceof NotLoaded)
        return { needed: error.needed };

      // No answer says nothing about the findings that are there. The next
      // change asks again.
      if (reason === "edit") return;

      // The local YAML provider already publishes syntax errors in Problems.
      // They say nothing about the findings on the other lines.
      const local = localProblems(doc.getText(), draft.kind);
      if (!local.length) this.diagnostics.delete(doc.uri);

      showEveryProblem(doc.uri);
      if (reason === "rejected" || !local.length) throw error;

      if (reason === "manual") {
        goTo(doc, rangeOf(doc, local[0]));
        window.setStatusBarMessage(
          t("Fix YAML errors in Problems before validating."),
          5000,
        );
      }
      return { count: local.length, truncated: false };
    }
  }

  schedule(doc: TextDocument) {
    this.cancel(doc);
    const draft = this.lookup(doc.uri);
    const remote = this.current();
    if (
      !draft ||
      !remote ||
      draft.home !== remote.home ||
      !workspace.isTrusted ||
      !can(remote, "editor.validate") ||
      !workspace.getConfiguration("spook.checks").get("askHome", true)
    )
      return this.clear(doc);
    this.pending.set(
      doc,
      setTimeout(() => {
        this.pending.delete(doc);
        if (
          !doc.isClosed &&
          this.current() === remote &&
          this.lookup(doc.uri) === draft
        )
          void this.check(doc, draft, "edit");
      }, 1000),
    );
  }

  refresh() {
    for (const doc of workspace.textDocuments)
      if (doc.uri.scheme === "spook") this.clear(doc);
  }

  dispose() {
    for (const doc of this.pending.keys()) this.clear(doc);
  }
}

export function registerValidation(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  current: () => Remote | undefined,
  homeData?: (doc: TextDocument) => HomeData | undefined,
) {
  const diagnostics = calmProblems("spook.validation");
  const checks = new DraftChecks(diagnostics, lookup, current, homeData);

  context.subscriptions.push(
    diagnostics,
    registerValidateOpen(current, lookup, (doc, draft, batch) =>
      checks.check(doc, draft, "batch", batch),
    ),
    languages.registerCodeActionsProvider(
      { scheme: "spook" },
      {
        provideCodeActions(doc, selection, context) {
          if (context.only && !context.only.contains(CodeActionKind.QuickFix))
            return;
          const fixes = checks.fixesFor(doc);
          if (!fixes?.length) return;
          return syntaxActions(
            doc,
            selection,
            fixes,
            "draft",
            context.diagnostics,
          );
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length || document.uri.scheme !== "spook") return;
      checks.schedule(document);
      checks.scriptNotes.edited(document);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme !== "spook") return;
      checks.clear(doc);
      checks.scriptNotes.refresh();
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks.askHome")) checks.refresh();
    }),
    checks,
  );
  return {
    refresh: () => checks.refresh(),
    refreshScriptNotes: () => checks.scriptNotes.refresh(),
    manual: async (doc: TextDocument, draft: Draft) => {
      await checks.check(doc, draft, "manual");
    },
    rejected: (doc: TextDocument, draft: Draft) =>
      checks.check(doc, draft, "rejected"),
  };
}
