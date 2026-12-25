import {
  CodeAction,
  CodeActionKind,
  Diagnostic,
  DiagnosticSeverity,
  type ExtensionContext,
  languages,
  Range,
  type TextDocument,
  type Uri,
  window,
  workspace,
  WorkspaceEdit,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { suggestions as localFixes } from "../cleanup/analysis.ts";
import { possibleCredential } from "../configuration/credentials.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { changedFields } from "../scripts/draft-catalog.ts";
import { scriptCallSites } from "../scripts/input-sites.ts";
import { diagnostics as localProblems } from "../yaml/diagnostics.ts";
import { calmProblems, showEveryProblem } from "./calm/calm-problems.ts";
import { diagnosticFor, firstProblem, goTo } from "./home-findings.ts";
import { legacyKey, type SyntaxFix } from "./modern-syntax.ts";
import { checkAfterAsking } from "./needed.ts";
import {
  type Batch,
  type Checked,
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
type Found = { issues: Diagnostic[]; truncated: boolean };
type Span = { start: number; end: number };
type ScriptNote = { action: string; note: Diagnostic };

function range(doc: TextDocument, span: Span) {
  return new Range(doc.positionAt(span.start), doc.positionAt(span.end));
}

function fixActions(doc: TextDocument, title: string, fixes: SyntaxFix[]) {
  const direct = fixes.length === 1 ? new WorkspaceEdit() : undefined;
  const review = new WorkspaceEdit();
  let count = 0;
  const labels = new Map<string, number>();
  for (const fix of fixes) {
    for (const change of fix.changes) {
      count++;
      const span = range(doc, change);
      const label = doc.getText(span) + " → " + change.text;
      labels.set(label, (labels.get(label) ?? 0) + 1);
      direct?.replace(doc.uri, span, change.text, {
        label,
        needsConfirmation: false,
      });
      review.replace(doc.uri, span, change.text, {
        label,
        needsConfirmation: true,
      });
    }
  }
  // Individual key fixes already name both tokens. A dashboard gesture
  // can require several coordinated changes even for a single fix.
  const summary = [...labels]
    .map(([label, count]) =>
      count === 1 ? label : label + " (×" + count + ")",
    )
    .join(", ");
  const edits = count > fixes.length ? ` (${t("{0} edits", count)})` : "";
  if (!direct || fixes[0].findings[0].code === "dashboard_call_service")
    title += edits + " · " + summary;
  const preview = new CodeAction(
    direct ? t("Review {0}…", summary + edits) : title,
    CodeActionKind.QuickFix,
  );
  preview.edit = review;
  if (!direct) return [preview];
  const action = new CodeAction(title, CodeActionKind.QuickFix);
  action.edit = direct;
  action.isPreferred = true;
  return [action, preview];
}

export function syntaxActions(
  doc: TextDocument,
  selection: Range,
  fixes: SyntaxFix[],
  target: "draft" | "file",
  problems: readonly Diagnostic[] = [],
) {
  const actions = fixes
    .filter((fix) =>
      fix.findings.some((finding) =>
        range(doc, finding.span).intersection(selection),
      ),
    )
    .flatMap((fix) => fixActions(doc, fix.title, [fix]));
  if (actions.length && fixes.length > 1)
    actions.push(
      ...fixActions(
        doc,
        target === "draft"
          ? t("Update all {0} legacy syntax uses in this draft", fixes.length)
          : t("Update all {0} legacy syntax uses in this file", fixes.length),
        fixes,
      ),
    );
  // VS Code lists actions that name the problem they solve first.
  const solved = problems.filter(
    (problem) =>
      problem.source === "Spook" && problem.range.intersection(selection),
  );
  if (solved.length) for (const action of actions) action.diagnostics = solved;
  return actions;
}

// Remote validation receives one document. Local script fields can inform
// completions in its callers, but are never part of that request.
async function scriptFieldNotes(
  doc: TextDocument,
  draft: Draft,
  data: HomeData,
  active: () => boolean,
) {
  const text = doc.getText();
  if (draft.kind === "scene" || !text.includes("script.")) return [];
  const calls = scriptCallSites({
    kind: draft.kind,
    text,
    start: 0,
    end: text.length,
  });
  if (!calls.length) return [];
  const catalog = await data.actions().catch(() => undefined);
  const changed = catalog?.draftScripts;
  if (!changed?.size || !active()) return [];
  const scripts = calls.some((call) => call.entity)
    ? await data.scripts().catch(() => undefined)
    : undefined;
  if (!active()) return [];
  const notes: ScriptNote[] = [];
  for (const call of calls) {
    const action = call.entity ? scripts?.action(call.entity) : call.action;
    if (!action || !changed.has(action)) continue;
    const note = new Diagnostic(
      range(doc, call),
      t(
        "Home Assistant uses the saved version of {0}. Save the script’s field changes and validate again.",
        action,
      ),
      DiagnosticSeverity.Information,
    );
    note.source = "Spook";
    note.code = "script.draft_fields";
    notes.push({ action, note });
  }
  return notes;
}

function tell(
  doc: TextDocument,
  reason: "manual" | "rejected",
  { issues, truncated }: Found,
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

export function registerValidation(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  current: () => Remote | undefined,
  homeData?: (doc: TextDocument) => HomeData | undefined,
) {
  const diagnostics = calmProblems("spook.validation");
  const pending = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const requests = new WeakMap<TextDocument, object>();
  const suggestions = new WeakMap<TextDocument, SyntaxFix[]>();
  const callers = new Map<
    TextDocument,
    { findings: Diagnostic[]; notes: ScriptNote[] }
  >();

  // A script save can advance its baseline without changing either buffer.
  // Keep the remote findings and notes for other scripts intact.
  function changedScripts(wanted: Set<string>) {
    const home = current()?.home;
    const result = new Set<string>();
    for (const doc of workspace.textDocuments) {
      if (doc.uri.scheme !== "spook" || doc.isClosed) continue;
      const script = lookup(doc.uri);
      if (
        script?.kind === "script" &&
        script.home === home &&
        !script.isNew &&
        !script.accessIssue &&
        wanted.has("script." + script.key) &&
        changedFields(doc, script.original)
      )
        result.add("script." + script.key);
    }
    return result;
  }

  function refreshScriptNotes(edited?: string) {
    if (!callers.size) return;
    // Typing in an unrelated script must not trigger field parsing on each key.
    const wanted = new Set<string>();
    for (const { notes } of callers.values())
      for (const { action } of notes) wanted.add(action);
    if (edited && !wanted.has(edited)) return;
    const changed = changedScripts(wanted);
    for (const [doc, entry] of callers) {
      const notes = entry.notes.filter(({ action }) => changed.has(action));
      if (notes.length === entry.notes.length) continue;
      if (notes.length) entry.notes = notes;
      else callers.delete(doc);
      diagnostics.set(
        doc.uri,
        entry.findings.concat(notes.map(({ note }) => note)),
      );
    }
  }

  function cancel(doc: TextDocument) {
    clearTimeout(pending.get(doc));
    pending.delete(doc);
    requests.delete(doc);
    callers.delete(doc);
    suggestions.delete(doc);
  }
  function clear(doc: TextDocument) {
    cancel(doc);
    diagnostics.delete(doc.uri);
  }

  // Which of the findings to show here, and which only to count: the local
  // YAML checks can show the same warning at this exact key already.
  function problemsFor(doc: TextDocument, draft: Draft, findings: Finding[]) {
    const legacy =
      draft.kind !== "dashboard" && findings.some((f) => legacyKey(f.code));
    const showLegacy =
      !legacy ||
      workspace
        .getConfiguration("spook.checks", doc.uri)
        .get("oldSyntax", true);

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

  // The calls to scripts whose fields changed, but were not saved yet.
  async function changedFieldNotes(
    doc: TextDocument,
    draft: Draft,
    active: () => boolean,
  ) {
    const data = homeData?.(doc);
    if (!data) return [];

    const candidates = await scriptFieldNotes(doc, draft, data, active);
    if (!candidates.length || !active()) return [];

    // A script may have been saved while resolving a renamed target.
    const changed = changedScripts(
      new Set(candidates.map(({ action }) => action)),
    );
    return candidates.filter(({ action }) => changed.has(action));
  }

  // Asks the home, and shows what it found in Problems. Nothing back means
  // that there is nothing to tell: somebody said no, or the draft moved on.
  async function askAndPublish(
    { remote, doc, draft, reason, active }: Request,
    approved?: string[],
  ): Promise<Found | undefined> {
    const validate = (approved?: string[]) =>
      validateDraft(remote, draft, doc.getText(), approved);
    const checked =
      reason === "manual"
        ? await checkAfterAsking(draft.ref.id, validate, active)
        : await validate(approved);
    if (!checked) return;

    if (!active()) {
      // Whoever saves has to hear that this is not about the draft as it is.
      if (reason === "rejected")
        throw new Error(t("The draft changed during validation."));
      return;
    }

    const { issues, published } = problemsFor(doc, draft, checked.findings);
    if (reason === "manual" || reason === "batch") {
      const notes = await changedFieldNotes(doc, draft, active);
      if (!active()) return;

      if (notes.length) {
        callers.set(doc, { findings: published.slice(), notes });
        for (const { note } of notes) {
          issues.push(note);
          published.push(note);
        }
      }
    }

    diagnostics.set(doc.uri, published);
    if (draft.kind === "dashboard") suggestions.set(doc, checked.fixes);
    if (reason !== "edit") showEveryProblem(doc.uri);
    return { issues, truncated: checked.truncated };
  }

  async function check(
    doc: TextDocument,
    draft: Draft,
    reason: Reason,
    batch?: Batch,
  ): Promise<Checked | undefined> {
    const remote = current();
    if (!remote || remote.home !== draft.home)
      throw new Error(t("Connect to the home that owns this draft first."));

    cancel(doc);
    if (
      reason === "edit" &&
      (!workspace.isTrusted || possibleCredential(doc.getText()))
    ) {
      diagnostics.delete(doc.uri);
      return;
    }

    const version = doc.version;
    const token = {};
    requests.set(doc, token);
    const active = () =>
      !batch?.cancelled() &&
      requests.get(doc) === token &&
      !doc.isClosed &&
      version === doc.version &&
      remote === current() &&
      draft === lookup(doc.uri);

    try {
      // Home Assistant sees the same mistake, and says less about it.
      const mistake = localProblems(doc.getText(), draft.kind).find(
        ({ code }) => code === "yaml.syntax",
      );
      if (mistake && reason === "rejected") {
        diagnostics.delete(doc.uri);
        showEveryProblem(doc.uri);
        void window.showErrorMessage(t("Not saved. {0}", mistake.message));
        return;
      }
      if (mistake) throw new Error(mistake.message);

      const found = await askAndPublish(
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
      if (!local.length) diagnostics.delete(doc.uri);

      showEveryProblem(doc.uri);
      if (reason === "rejected" || !local.length) throw error;

      if (reason === "manual") {
        goTo(doc, range(doc, local[0]));
        window.setStatusBarMessage(
          t("Fix YAML errors in Problems before validating."),
          5000,
        );
      }
      return { count: local.length, truncated: false };
    }
  }

  function schedule(doc: TextDocument) {
    cancel(doc);
    const draft = lookup(doc.uri);
    const remote = current();
    if (
      !draft ||
      !remote ||
      draft.home !== remote.home ||
      !workspace.isTrusted ||
      !remote.client.result.capabilities.includes("editor.validate") ||
      !workspace.getConfiguration("spook.checks").get("askHome", true)
    )
      return clear(doc);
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
    registerValidateOpen(current, lookup, (doc, draft, batch) =>
      check(doc, draft, "batch", batch),
    ),
    languages.registerCodeActionsProvider(
      { scheme: "spook" },
      {
        provideCodeActions(doc, selection, context) {
          if (context.only && !context.only.contains(CodeActionKind.QuickFix))
            return;
          const draft = lookup(doc.uri);
          if (!draft) return;
          const fixes =
            draft.kind === "dashboard"
              ? suggestions.get(doc)
              : localFixes(doc, draft.kind);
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
      schedule(document);
      if (!callers.size) return;
      const script = lookup(document.uri);
      if (script?.kind === "script") refreshScriptNotes("script." + script.key);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme !== "spook") return;
      clear(doc);
      refreshScriptNotes();
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks.askHome")) refresh();
    }),
    {
      dispose() {
        for (const doc of pending.keys()) clear(doc);
      },
    },
  );
  return {
    refresh,
    refreshScriptNotes,
    manual: async (doc: TextDocument, draft: Draft) => {
      await check(doc, draft, "manual");
    },
    rejected: (doc: TextDocument, draft: Draft) =>
      check(doc, draft, "rejected"),
  };
}
