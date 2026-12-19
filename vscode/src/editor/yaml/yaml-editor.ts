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
import { registerColors } from "./colors.ts";
import { registerInputFixes } from "../validation/input-fixes.ts";
import { registerPathCommands } from "../navigation/path-commands.ts";
import { registerTriggerTools } from "../automations/trigger-tools.ts";
import { registerSelection } from "../navigation/selection-provider.ts";
import { registerOutline } from "../navigation/outline-provider.ts";
import { diagnostics } from "./diagnostics.ts";
import type { Draft } from "../drafts/draft.ts";
import { registerFormatting } from "./format-provider.ts";
import { registerTemplateChecks } from "../templates/template-problems.ts";
import { registerIconPreview } from "../icons/icon-preview.ts";
import { folderOf } from "../configuration/workspace.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { registerIconCompletion } from "../icons/icon-completion.ts";

export function registerYamlEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
  resolve: ResolveSource,
  linked: ReturnType<typeof registerLinkedEditor>["resolve"],
) {
  const problems = languages.createDiagnosticCollection("spook");
  const { preview, refreshIcons } = registerIconPreview(context, resolve);
  const timers = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  let connected: Remote | undefined;
  const triggerIssues = registerTriggerTools(context, lookup);
  const checks = registerTemplateChecks(context, lookup);

  function check(doc: TextDocument) {
    const draft = lookup(doc.uri);
    if (!draft) return;
    const text = doc.getText();
    const issues = diagnostics(text, draft.kind);
    const diagnostic = diagnosticsFor(doc);
    const local = issues.length
      ? issues.map((issue) => diagnostic(issue, DiagnosticSeverity.Error))
      : triggerIssues(doc);
    problems.set(doc.uri, local);
    if (issues.length || draft.kind === "dashboard") return;
    const data = dataFor(doc);
    if (!data || (!data.supportsSchemas && !data.supportsPlatforms)) return;
    const version = doc.version;
    const cancelled = () =>
      doc.isClosed || doc.version !== version || dataFor(doc) !== data;
    void inputProblems(text, schemasFor(data), cancelled).then((warnings) => {
      if (!cancelled())
        problems.set(doc.uri, [
          ...local,
          ...warnings.map((issue) =>
            diagnostic(issue, DiagnosticSeverity.Warning),
          ),
        ]);
    });
  }

  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inputs = languages.createDiagnosticCollection(
    "spook.configurationInputs",
  );

  async function checkConfiguration(doc: TextDocument, request: number) {
    const source = await linked(doc);
    if (
      !source ||
      (!source.data.supportsSchemas && !source.data.supportsPlatforms)
    )
      return;
    const cancelled = () => request !== revision || !source.current();
    const warnings = await configurationInputProblems(
      source.sections,
      schemasFor(source.data),
      cancelled,
    );
    if (cancelled()) return;
    const diagnostic = diagnosticsFor(doc);
    inputs.set(
      doc.uri,
      warnings.map((issue) => diagnostic(issue, DiagnosticSeverity.Warning)),
    );
  }

  function refreshConfiguration() {
    clearTimeout(timer);
    inputs.clear();
    const request = ++revision;
    timer = setTimeout(() => {
      const docs = new Set(
        window.visibleTextEditors.map((editor) => editor.document),
      );
      for (const doc of docs)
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

  context.subscriptions.push(
    problems,
    inputs,
    registerColors(),
    registerIconCompletion(resolve),
    registerOutline(lookup),
    registerSelection(),
    registerPathCommands(),
    registerInputFixes(resolve),
    registerFormatting(lookup, () => connected),
    workspace.onDidOpenTextDocument(check),
    workspace.onDidChangeTextDocument(({ document: doc, contentChanges }) => {
      if (!contentChanges.length || !lookup(doc.uri)) return;
      cancel(doc);
      timers.set(
        doc,
        setTimeout(() => {
          timers.delete(doc);
          check(doc);
          void preview(doc);
        }, 250),
      );
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme !== "spook") return;
      cancel(doc);
      problems.delete(doc.uri);
    }),
    window.onDidChangeVisibleTextEditors(refreshConfiguration),
    {
      dispose() {
        revision++;
        clearTimeout(timer);
        for (const doc of timers.keys()) cancel(doc);
      },
    },
  );
  function changeHome(remote?: Remote) {
    connected = remote;
    checks(remote);
    refreshConfiguration();
    refreshIcons();
    for (const doc of workspace.textDocuments)
      if (doc.uri.scheme === "spook") check(doc);
  }
  return { changeHome, refreshConfiguration };
}

function diagnosticsFor(doc: TextDocument) {
  return (
    { start, end, message }: { start: number; end: number; message: string },
    severity: DiagnosticSeverity,
  ) => {
    const issue = new Diagnostic(
      new Range(doc.positionAt(start), doc.positionAt(end)),
      message,
      severity,
    );
    issue.source = "Spook";
    if (severity === DiagnosticSeverity.Warning) issue.code = "input.value";
    return issue;
  };
}
