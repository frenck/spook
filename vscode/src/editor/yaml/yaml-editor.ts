import { mayCallScript } from "../scripts/callers.ts";
import { configurationSyntaxIssues } from "../validation/configuration-syntax.ts";
import { selectorProblems } from "../configuration/blueprints/selector-problems.ts";
import { responseProblems } from "../validation/response-values.ts";
import { durationProblems } from "../validation/duration.ts";
import {
  localScriptInputProblems,
  scriptInputProblems,
} from "../scripts/input-check.ts";
import { managedLossWarnings } from "../roundtrip/losses.ts";
import { noteProblems } from "../roundtrip/keep-notes.ts";
import { registerNotes } from "../roundtrip/note-provider.ts";
import { callProblems } from "../templates/calls/problems.ts";
import { originalMessages, syntaxProblems } from "./syntax-problems.ts";
import { calmProblems, evidence } from "../validation/calm/calm-problems.ts";
import { registerTargetPicker } from "../validation/capabilities/picker.ts";
import { checkCapabilities } from "../validation/capabilities/check.ts";
import { visibleCapabilities } from "../validation/capabilities/visible.ts";
import type { Entity } from "../home/entities.ts";
import { registerScriptCalls } from "../scripts/call-editor.ts";
import {
  configurationYaml,
  type ValidationSection,
} from "../configuration/sections.ts";
import { checkBlueprint } from "../blueprints/instance.ts";
import { checkActions } from "../validation/action-issues.ts";
import type { ResolveSource } from "../completion/source.ts";
import {
  Diagnostic,
  DiagnosticSeverity,
  languages,
  Range,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import {
  configurationInputProblems,
  inputProblems,
  schemasFor,
} from "../validation/input-problems.ts";
import type { HomeData } from "../home/home-data.ts";
import { registerConfigurationHighlighting } from "../configuration/highlighting/provider.ts";
import { registerColors } from "./colors.ts";
import { registerInputFixes } from "../validation/input-fixes.ts";
import { registerTriggerTools } from "../automations/trigger-tools.ts";
import { registerSelection } from "../navigation/selection-provider.ts";
import { registerDocumentSymbols } from "../navigation/outline-provider.ts";
import { registerMistakeFixes } from "./mistakes/fixes.ts";
import { yamlMistakes } from "./mistakes/mistakes.ts";
import { diagnostics, isFieldError } from "./diagnostics.ts";
import type { Draft } from "../drafts/draft.ts";
import { registerFormatting } from "./format-provider.ts";
import { sayMissing, type Missing } from "../targets/ignore/missing.ts";
import { registerTemplateChecks } from "../templates/template-problems.ts";
import { registerIconPreview } from "../icons/icon-preview.ts";
import {
  folderOf,
  type configurationProjects,
} from "../configuration/workspace.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { registerIconCompletion } from "../icons/icon-completion.ts";

export function registerYamlEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
  resolve: ResolveSource,
  linked: ReturnType<typeof registerLinkedEditor>["forValidation"],
  projects: ReturnType<typeof configurationProjects>,
  invalidateScripts: () => void = () => {},
) {
  const problems = syntaxProblems(languages, calmProblems("spook"));
  const { preview, refreshIcons } = registerIconPreview(context, resolve);
  const timers = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  let connected: Remote | undefined;
  const triggerIssues = registerTriggerTools(context, lookup);
  const checks = registerTemplateChecks(context, lookup, async (doc) => {
    const source = await linked(doc);
    return source?.data ? source : undefined;
  });

  let catalogRevision = 0;
  const visible = () =>
    new Set(window.visibleTextEditors.map((editor) => editor.document));
  const capabilities = visibleCapabilities(
    () => connected,
    visible,
    refreshVisible,
  );

  function refreshVisible() {
    catalogRevision++;
    for (const doc of visible()) if (lookup(doc.uri)) schedule(doc);
    refreshConfiguration();
  }

  // What the home said about names and fields, until it answers again.
  const answers = new WeakMap<TextDocument, Diagnostic[]>();

  async function check(doc: TextDocument) {
    const draft = lookup(doc.uri);
    if (!draft) return;
    const text = doc.getText();
    const { kind } = draft;
    const section: ValidationSection | undefined =
      kind === "scene" ? undefined : { kind, text, start: 0, end: text.length };
    const issues = diagnostics(text, kind, configurationYaml(doc));
    const diagnostic = diagnosticsFor(doc);
    const local = issues.length
      ? issues.map((issue) => diagnostic(issue, DiagnosticSeverity.Error))
      : triggerIssues(doc);
    if (!issues.length && section)
      for (const problem of durationProblems(section))
        local.push(
          diagnostic(
            { ...problem, code: "duration.unit" },
            DiagnosticSeverity.Error,
          ),
        );
    if (!issues.length && draft.kind === "script")
      for (const problem of selectorProblems(text, "script"))
        local.push(
          diagnostic(
            problem,
            problem.uncertain
              ? DiagnosticSeverity.Warning
              : DiagnosticSeverity.Error,
          ),
        );
    if (!issues.length && section)
      for (const problem of responseProblems(section))
        local.push(
          diagnostic(
            problem,
            problem.code === "response.empty"
              ? DiagnosticSeverity.Warning
              : DiagnosticSeverity.Error,
          ),
        );
    if (draft.kind !== "dashboard" && draft.kind !== "scene")
      local.push(...configurationSyntaxIssues(doc, draft.kind));
    const comments = workspace
      .getConfiguration("spook.cleanup", doc.uri)
      .get("managedComments", true);
    const notes = comments ? noteProblems(doc, draft.kind) : [];
    local.push(
      ...notes
        .filter(({ leftAlone }) => !leftAlone)
        .map((issue) => diagnostic(issue, DiagnosticSeverity.Information)),
      ...managedLossWarnings(text, comments, notes).map((issue) =>
        diagnostic(issue, DiagnosticSeverity.Warning),
      ),
    );
    const data = dataFor(doc);
    if (!data) answers.delete(doc);
    problems.set(doc.uri, [...local, ...(answers.get(doc) ?? [])]);
    if (issues.length || !section || !data) return capabilities.set(doc);
    const version = doc.version;
    const request = catalogRevision;
    const scriptRequest = scriptRevisions.get(doc);
    const cancelled = () =>
      request !== catalogRevision ||
      scriptRequest !== scriptRevisions.get(doc) ||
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
    answers.set(doc, results);
    problems.set(doc.uri, [...local, ...results]);
  }

  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inputs = calmProblems("spook.configurationInputs");

  async function checkConfiguration(doc: TextDocument, request: number) {
    const version = doc.version;
    const source = await linked(doc);
    if (request !== revision) return;
    if (!source) {
      inputs.delete(doc.uri);
      return capabilities.set(doc);
    }
    const cancelled = () =>
      request !== revision ||
      doc.isClosed ||
      doc.version !== version ||
      !source.current();
    if (cancelled()) return;
    // An unfinished line can hide whole sections. Nothing is known about the
    // others then, so what they showed stays.
    if (configurationYaml(doc).errors.length || source.mistakes().length)
      return;
    const data = source.data;
    if (!data) {
      capabilities.set(doc);
      if (
        !source.readScript ||
        !checksNamesAndFields() ||
        !source.sections.some((section) => section.text.includes("script."))
      )
        return inputs.delete(doc.uri);
      const issues = await localScriptInputProblems(
        source.sections,
        source.readScript,
        cancelled,
      ).catch(() => []);
      if (cancelled()) return;
      const diagnostic = diagnosticsFor(doc);
      inputs.set(
        doc.uri,
        issues.map((issue) => diagnostic(issue, DiagnosticSeverity.Warning)),
      );
      return;
    }
    let sections: ValidationSection[] = source.sections;
    if (source.dashboard) {
      const text = doc.getText();
      sections = [{ kind: "dashboard", text, start: 0, end: text.length }];
    }
    const results = await liveDiagnostics(
      doc,
      data,
      sections,
      cancelled,
      (entities) => capabilities.set(doc, data, entities),
    );
    if (!cancelled()) inputs.set(doc.uri, results);
  }

  function refreshConfiguration() {
    clearTimeout(timer);
    const request = ++revision;
    timer = setTimeout(() => {
      const shown = visible();
      inputs.keep(shown);
      for (const doc of shown)
        if (folderOf(doc.uri)) {
          void checkConfiguration(doc, request);
          void preview(doc);
        }
    }, 350);
  }

  function cancel(doc: TextDocument) {
    clearTimeout(timers.get(doc));
    timers.delete(doc);
  }

  function schedule(doc: TextDocument) {
    cancel(doc);
    timers.set(
      doc,
      setTimeout(() => {
        timers.delete(doc);
        void check(doc);
        void preview(doc);
      }, 250),
    );
  }

  // The file provider can release a draft before our close handler runs.
  const scriptRevisions = new WeakMap<TextDocument, symbol>();
  const scripts = new WeakMap<TextDocument, Draft>();
  function rememberScript(doc: TextDocument) {
    const draft = lookup(doc.uri);
    if (draft?.kind === "script") scripts.set(doc, draft);
    return scripts.get(doc);
  }
  workspace.textDocuments.forEach(rememberScript);
  function refreshCallers(doc: TextDocument) {
    const script = rememberScript(doc);
    // Nobody reads the inputs of a script that the home does not have yet. The
    // home says it when it is there.
    if (!script || script.isNew) return;
    invalidateScripts();
    for (const caller of workspace.textDocuments) {
      if (
        caller !== doc &&
        !caller.isClosed &&
        dataFor(caller) &&
        mayCallScript(caller, script)
      ) {
        scriptRevisions.set(caller, Symbol());
        schedule(caller);
      }
    }
  }

  function refreshActions() {
    catalogRevision++;
    refreshConfiguration();
    for (const doc of workspace.textDocuments) {
      const draft = lookup(doc.uri);
      if (draft) schedule(doc);
    }
  }

  context.subscriptions.push(
    problems,
    inputs,
    capabilities,
    registerColors(),
    registerConfigurationHighlighting(),
    registerIconCompletion(resolve),
    registerDocumentSymbols(lookup),
    registerSelection(),
    registerInputFixes(resolve),
    registerNotes(lookup),
    registerMistakeFixes({ scheme: "spook" }, (doc) => {
      const draft = lookup(doc.uri);
      return draft && yamlMistakes(doc.getText(), draft.kind);
    }),
    registerTargetPicker(resolve),
    registerScriptCalls(resolve),
    registerFormatting(lookup, () => connected, projects),
    workspace.onDidOpenTextDocument((doc) => {
      refreshCallers(doc);
      void check(doc);
    }),
    workspace.onDidChangeTextDocument(({ document: doc, contentChanges }) => {
      if (!contentChanges.length || !lookup(doc.uri)) return;
      schedule(doc);
      refreshCallers(doc);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      capabilities.set(doc);
      if (doc.uri.scheme !== "spook") return;
      refreshCallers(doc);
      cancel(doc);
      problems.delete(doc.uri);
    }),
    window.onDidChangeVisibleTextEditors(() => {
      capabilities.sync();
      refreshVisible();
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("spook.cleanup") ||
        event.affectsConfiguration("spook.checks")
      )
        refreshActions();
    }),
    {
      dispose() {
        revision++;
        catalogRevision++;
        clearTimeout(timer);
        for (const doc of timers.keys()) cancel(doc);
      },
    },
  );
  function changeHome(remote?: Remote) {
    capabilities.reset();
    for (const doc of workspace.textDocuments) answers.delete(doc);
    connected = remote;
    checks(remote);
    inputs.clear();
    refreshConfiguration();
    refreshIcons();
    for (const doc of workspace.textDocuments)
      if (doc.uri.scheme === "spook") check(doc);
  }
  return {
    changeHome,
    refreshConfiguration,
    refreshActions,
    refreshVisible,
    refreshFileTemplates: checks.refreshFiles,
  };
}

function checksNamesAndFields() {
  return workspace.getConfiguration("spook.checks").get("namesAndFields", true);
}

async function liveDiagnostics(
  doc: TextDocument,
  data: HomeData,
  source: ValidationSection | ValidationSection[],
  cancelled: () => boolean,
  observe?: (entities: Entity[]) => void,
) {
  if (!checksNamesAndFields()) {
    observe?.([]);
    return [];
  }

  const schema = schemasFor(data);
  const local = Array.isArray(source);
  let watched: Entity[] = [];
  const sections = local ? source : [source];
  const [blueprint, values, actions, support, calls, scripts] =
    await Promise.all([
      local || source.kind === "dashboard"
        ? []
        : checkBlueprint(source.text, source.kind, data, cancelled),
      !data.supportsSchemas && !data.supportsPlatforms
        ? []
        : local
          ? configurationInputProblems(source, schema, cancelled)
          : inputProblems(
              source.text,
              schema,
              cancelled,
              undefined,
              configurationYaml(doc),
            ),
      checkActions(sections, data, cancelled),
      checkCapabilities(sections, data, cancelled, (entities) => {
        watched = entities;
      }).catch(() => []),
      callProblems(sections, data, cancelled).catch(() => []),
      scriptInputProblems(sections, data, cancelled).catch(() => []),
    ]);
  if (cancelled()) return [];
  observe?.(watched);
  const reported = new Set(values.map((issue) => issue.start));
  const additional = support.filter((issue) => !reported.has(issue.start));
  const diagnostic = diagnosticsFor(doc);
  return [
    ...blueprint,
    ...values,
    ...actions,
    ...additional,
    ...calls,
    ...scripts.filter((issue) => !reported.has(issue.start)),
  ].map((issue) =>
    diagnostic(
      issue,
      issue.code === "script.removed_input"
        ? DiagnosticSeverity.Information
        : isFieldError(issue.code) || issue.code?.startsWith("template.call.")
          ? DiagnosticSeverity.Error
          : DiagnosticSeverity.Warning,
    ),
  );
}

function diagnosticsFor(doc: TextDocument) {
  return (
    {
      start,
      end,
      message,
      original,
      evidence: below,
      code,
      gone,
    }: {
      start: number;
      end: number;
      message: string;
      code?: string;
      original?: string;
      evidence?: number;
      gone?: Missing;
    },
    severity: DiagnosticSeverity,
  ) => {
    const issue = new Diagnostic(
      new Range(doc.positionAt(start), doc.positionAt(end)),
      message,
      severity,
    );
    if (original) originalMessages.set(issue, original);
    if (below) evidence.set(issue, below);
    issue.source = "Spook";
    if (gone) sayMissing(issue, gone);
    if (code) issue.code = code;
    else if (severity === DiagnosticSeverity.Warning)
      issue.code = "input.value";
    return issue;
  };
}
