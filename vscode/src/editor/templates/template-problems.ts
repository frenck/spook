import {
  CodeActionKind,
  commands,
  type ExtensionContext,
  languages,
  type TextDocument,
  type Uri,
  window,
  workspace,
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
import { showEveryProblem } from "../validation/calm/calm-problems.ts";
import { TemplateAnswers } from "./template-answers.ts";
import {
  type Finding,
  type Scope,
  TemplateFindings,
} from "./template-findings.ts";

type LinkedSource = { sections: Section[]; current(): boolean };
type ResolveSource = (doc: TextDocument) => Promise<LinkedSource | undefined>;

// The home gets no more requests than this for one file.
const maxSections = 24;

// For the person who asked for the check.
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

const isVisible = (doc: TextDocument) =>
  window.visibleTextEditors.some((editor) => editor.document === doc);

// Asks the home about the templates of a file, a moment after the last change.
class TemplateChecks {
  private readonly findings: TemplateFindings;
  private readonly answers = new TemplateAnswers();
  private readonly pending = new Map<
    TextDocument,
    ReturnType<typeof setTimeout>
  >();
  private readonly requests = new WeakMap<TextDocument, object>();
  private readonly lookup: (uri: Uri) => Draft | undefined;
  private readonly resolve?: ResolveSource;
  private remote?: Remote;
  private generation = 0;

  constructor(
    findings: TemplateFindings,
    lookup: (uri: Uri) => Draft | undefined,
    resolve?: ResolveSource,
  ) {
    this.findings = findings;
    this.lookup = lookup;
    this.resolve = resolve;
  }

  connect(remote?: Remote) {
    this.remote = remote;
    this.refresh();
  }

  // A draft, or a file in a folder that is linked to a home.
  covers(doc: TextDocument) {
    return !!this.lookup(doc.uri) || this.isLinkedFile(doc);
  }

  isLinkedFile(doc: TextDocument) {
    return (
      !!this.resolve &&
      doc.uri.scheme !== "spook" &&
      /\.ya?ml$/i.test(doc.uri.path)
    );
  }

  // The person asked for it, and hears how it went.
  async checkNow(doc: TextDocument) {
    this.cancel(doc);
    await this.check(doc, true);
  }

  private async check(doc: TextDocument, explicit: boolean) {
    const home = this.remote;
    const draft = this.lookup(doc.uri);
    if (
      !workspace.isTrusted ||
      !home ||
      (draft ? draft.home !== home.home : !this.isLinkedFile(doc))
    ) {
      this.findings.hide(doc);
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
    const epoch = this.generation;
    const request = {};
    this.requests.set(doc, request);
    let source: LinkedSource | undefined;
    const current = () =>
      workspace.isTrusted &&
      (!source || source.current()) &&
      epoch === this.generation &&
      !doc.isClosed &&
      version === doc.version &&
      this.lookup(doc.uri) === draft &&
      this.remote === home;
    const latest = () => this.requests.get(doc) === request && current();

    try {
      let scopes: Scope[];
      if (draft) {
        const text = doc.getText();
        if (!explicit && possibleCredential(text))
          return this.findings.hide(doc);
        scopes = [{ kind: draft.kind, text, start: 0 }];
      } else {
        source = await this.resolve?.(doc);
        if (!latest()) return;
        if (!source) {
          this.findings.hide(doc);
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
      const found: Finding[] = [];
      // The person who asks for a check gets answers of now.
      if (explicit) this.answers.forget(doc);
      const questions = this.answers.questions(
        home.client,
        doc,
        scopes.slice(0, maxSections),
      );
      for (const { scope, ask } of questions) {
        if (!latest() || (!draft && !explicit && !isVisible(doc))) return;
        const answer = await ask();
        if (!latest()) return;
        for (const finding of answer) {
          found.push({
            ...finding,
            scope,
            start: scope.start + finding.start,
            end: scope.start + finding.end,
          });
        }
      }

      this.findings.show(doc, found, { draft, current });
      if (explicit) {
        showEveryProblem(doc.uri);
        tellOutcome(scopes.length, found.length);
      }
    } catch (error) {
      // An answer about an earlier text cannot stand in for this one.
      if (latest() && !this.findings.has(doc)) this.findings.hide(doc);
      if (latest() && explicit)
        void window.showErrorMessage(
          messageOf(error, t("Could not check templates.")),
        );
    }
  }

  private cancel(doc: TextDocument) {
    clearTimeout(this.pending.get(doc));
    this.pending.delete(doc);
  }

  // Says whether a check is coming.
  schedule(doc: TextDocument) {
    this.cancel(doc);
    if (
      !workspace.isTrusted ||
      !this.remote ||
      (this.isLinkedFile(doc) && !isVisible(doc)) ||
      !workspace.getConfiguration("spook.checks").get("askHome", true)
    )
      return false;
    this.pending.set(
      doc,
      setTimeout(() => {
        this.pending.delete(doc);
        void this.check(doc, false);
      }, 750),
    );
    return true;
  }

  // The next check asks about everything again. What is on the screen stays.
  forgetAnswers() {
    this.answers.clear();
  }

  refresh() {
    this.generation++;
    this.forgetAnswers();
    this.findings.clear();
    for (const doc of this.pending.keys()) this.cancel(doc);
    for (const doc of workspace.textDocuments)
      if (this.covers(doc)) this.schedule(doc);
  }

  private outdate(doc: TextDocument) {
    this.cancel(doc);
    this.requests.delete(doc);
    this.findings.outdate(doc);
  }

  forget(doc: TextDocument) {
    this.outdate(doc);
    this.answers.forget(doc);
    this.findings.hide(doc);
  }

  // Without a new check, nothing would ever correct the old findings.
  recheck(doc: TextDocument) {
    this.outdate(doc);
    if (!this.schedule(doc)) this.findings.hide(doc);
  }

  refreshFiles() {
    if (!this.resolve) return;
    for (const doc of workspace.textDocuments) {
      if (!this.isLinkedFile(doc)) continue;
      if (this.findings.isCurrent(doc)) continue;
      if (this.findings.has(doc)) this.recheck(doc);
      else this.schedule(doc);
    }
  }

  dispose() {
    this.generation++;
    for (const doc of this.pending.keys()) this.cancel(doc);
  }
}

export function registerTemplateChecks(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  resolve?: ResolveSource,
) {
  const findings = new TemplateFindings();
  const checks = new TemplateChecks(findings, lookup, resolve);
  const refreshFiles = () => checks.refreshFiles();

  if (resolve)
    context.subscriptions.push(
      window.onDidChangeVisibleTextEditors(refreshFiles),
    );
  context.subscriptions.push(
    findings,
    languages.onDidChangeDiagnostics(({ uris }) => findings.localChanged(uris)),
    languages.registerCodeActionsProvider(
      yamlSelector,
      {
        provideCodeActions(doc, range, context, token) {
          if (
            token.isCancellationRequested ||
            (context.only && !context.only.contains(CodeActionKind.QuickFix))
          )
            return;
          return findings.fixes(doc, range, context);
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
    commands.registerCommand("spook.checkTemplates", async () => {
      const doc = window.activeTextEditor?.document;
      if (doc && checks.covers(doc)) await checks.checkNow(doc);
    }),
    workspace.onDidOpenTextDocument((doc) => {
      if (checks.covers(doc)) checks.schedule(doc);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length && checks.covers(document))
        checks.recheck(document);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === "spook" || checks.isLinkedFile(doc))
        checks.forget(doc);
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks.askHome")) checks.refresh();
    }),
    workspace.onDidGrantWorkspaceTrust(() => checks.refresh()),
    checks,
  );
  return Object.assign((remote?: Remote) => checks.connect(remote), {
    refreshFiles,
    forgetAnswers: () => checks.forgetAnswers(),
  });
}
