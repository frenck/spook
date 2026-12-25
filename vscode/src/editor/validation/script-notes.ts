import {
  Diagnostic,
  DiagnosticSeverity,
  type TextDocument,
  type Uri,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { changedFields } from "../scripts/draft-catalog.ts";
import { scriptCallSites } from "../scripts/input-sites.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { CalmProblems } from "./calm/calm-problems.ts";

type ScriptNote = { action: string; note: Diagnostic };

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
      rangeOf(doc, call),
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

// The notes at calls to scripts whose fields changed, but were not saved yet.
export class ScriptNotes {
  private readonly diagnostics: CalmProblems;
  private readonly lookup: (uri: Uri) => Draft | undefined;
  private readonly current: () => Remote | undefined;
  private readonly callers = new Map<
    TextDocument,
    { findings: Diagnostic[]; notes: ScriptNote[] }
  >();

  constructor(
    diagnostics: CalmProblems,
    lookup: (uri: Uri) => Draft | undefined,
    current: () => Remote | undefined,
  ) {
    this.diagnostics = diagnostics;
    this.lookup = lookup;
    this.current = current;
  }

  async find(
    doc: TextDocument,
    draft: Draft,
    data: HomeData,
    active: () => boolean,
  ) {
    const candidates = await scriptFieldNotes(doc, draft, data, active);
    if (!candidates.length || !active()) return [];

    // A script may have been saved while resolving a renamed target.
    const changed = this.changedScripts(
      new Set(candidates.map(({ action }) => action)),
    );
    return candidates.filter(({ action }) => changed.has(action));
  }

  // Next to the findings that the home itself has for this document.
  follow(doc: TextDocument, findings: Diagnostic[], notes: ScriptNote[]) {
    this.callers.set(doc, { findings, notes });
  }

  forget(doc: TextDocument) {
    this.callers.delete(doc);
  }

  edited(doc: TextDocument) {
    if (!this.callers.size) return;
    const script = this.lookup(doc.uri);
    if (script?.kind === "script") this.refresh("script." + script.key);
  }

  // A script save can advance its baseline without changing either buffer.
  // Keep the remote findings and notes for other scripts intact.
  refresh(edited?: string) {
    if (!this.callers.size) return;
    // Typing in an unrelated script must not trigger field parsing on each key.
    const wanted = new Set<string>();
    for (const { notes } of this.callers.values())
      for (const { action } of notes) wanted.add(action);
    if (edited && !wanted.has(edited)) return;
    const changed = this.changedScripts(wanted);
    for (const [doc, entry] of this.callers) {
      const notes = entry.notes.filter(({ action }) => changed.has(action));
      if (notes.length === entry.notes.length) continue;
      if (notes.length) entry.notes = notes;
      else this.callers.delete(doc);
      this.diagnostics.set(
        doc.uri,
        entry.findings.concat(notes.map(({ note }) => note)),
      );
    }
  }

  private changedScripts(wanted: Set<string>) {
    const home = this.current()?.home;
    const result = new Set<string>();
    for (const doc of workspace.textDocuments) {
      if (doc.uri.scheme !== "spook" || doc.isClosed) continue;
      const script = this.lookup(doc.uri);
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
}
