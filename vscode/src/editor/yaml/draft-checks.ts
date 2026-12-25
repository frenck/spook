import {
  type Diagnostic,
  DiagnosticSeverity,
  languages,
  type TextDocument,
  type Uri,
  workspace,
} from "vscode";

import {
  configurationYaml,
  type ValidationSection,
} from "../configuration/sections.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
import type { visibleCapabilities } from "../validation/capabilities/visible.ts";
import { diagnostics } from "./diagnostics.ts";
import { diagnosticsFor, liveDiagnostics } from "./live-diagnostics.ts";
import { contentDiagnostics, savingDiagnostics } from "./local-diagnostics.ts";
import { syntaxProblems } from "./syntax-problems.ts";

type DraftCheckHost = {
  lookup: (uri: Uri) => Draft | undefined;
  dataFor: (doc: TextDocument) => HomeData | undefined;
  triggerIssues: (doc: TextDocument) => Diagnostic[];
  capabilities: ReturnType<typeof visibleCapabilities>;
  preview: (doc: TextDocument) => Promise<void>;
};

// The problems in what is open from the home. What Spook sees itself shows at
// once, what only the home knows follows.
export class DraftChecks {
  private readonly host: DraftCheckHost;
  private readonly problems = syntaxProblems(languages, calmProblems("spook"));
  private readonly timers = new Map<
    TextDocument,
    ReturnType<typeof setTimeout>
  >();
  // What the home said about names and fields, until it answers again.
  private readonly answers = new WeakMap<TextDocument, Diagnostic[]>();
  // An answer counts for the actions and the scripts it was asked with.
  private catalogRevision = 0;
  private readonly scriptRevisions = new WeakMap<TextDocument, symbol>();

  constructor(host: DraftCheckHost) {
    this.host = host;
  }

  schedule(doc: TextDocument) {
    this.cancel(doc);
    this.timers.set(
      doc,
      setTimeout(() => {
        this.timers.delete(doc);
        void this.check(doc);
        void this.host.preview(doc);
      }, 250),
    );
  }

  // The home has other actions, triggers or names now.
  catalogChanged(docs: Iterable<TextDocument>) {
    this.catalogRevision++;
    for (const doc of docs) if (this.host.lookup(doc.uri)) this.schedule(doc);
  }

  // A script this one calls takes other inputs now.
  scriptChanged(caller: TextDocument) {
    this.scriptRevisions.set(caller, Symbol());
    this.schedule(caller);
  }

  forgetAnswers() {
    for (const doc of workspace.textDocuments) this.answers.delete(doc);
  }

  close(doc: TextDocument) {
    this.cancel(doc);
    this.problems.delete(doc.uri);
  }

  dispose() {
    this.catalogRevision++;
    for (const doc of this.timers.keys()) this.cancel(doc);
    this.problems.dispose();
  }

  async check(doc: TextDocument) {
    const { lookup, dataFor, triggerIssues, capabilities } = this.host;
    const draft = lookup(doc.uri);
    if (!draft) return;
    const { kind } = draft;
    const text = doc.getText();
    const section: ValidationSection | undefined =
      kind === "scene" ? undefined : { kind, text, start: 0, end: text.length };
    const syntax = diagnostics(text, kind, configurationYaml(doc));
    const diagnostic = diagnosticsFor(doc);
    const local = [
      ...(syntax.length
        ? syntax.map((issue) => diagnostic(issue, DiagnosticSeverity.Error))
        : [...triggerIssues(doc), ...contentDiagnostics(doc, kind, section)]),
      ...savingDiagnostics(doc, kind),
    ];

    const data = dataFor(doc);
    if (!data) this.answers.delete(doc);
    this.problems.set(doc.uri, [...local, ...(this.answers.get(doc) ?? [])]);
    if (syntax.length || !section || !data) return capabilities.set(doc);

    const { version } = doc;
    const catalog = this.catalogRevision;
    const scripts = this.scriptRevisions.get(doc);
    const cancelled = () =>
      catalog !== this.catalogRevision ||
      scripts !== this.scriptRevisions.get(doc) ||
      doc.isClosed ||
      doc.version !== version ||
      dataFor(doc) !== data;
    const results = await liveDiagnostics(
      doc,
      data,
      section,
      cancelled,
      (entities) => capabilities.set(doc, data, entities),
    );
    if (cancelled()) return;
    this.answers.set(doc, results);
    this.problems.set(doc.uri, [...local, ...results]);
  }

  private cancel(doc: TextDocument) {
    clearTimeout(this.timers.get(doc));
    this.timers.delete(doc);
  }
}
