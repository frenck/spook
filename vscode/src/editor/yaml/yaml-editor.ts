import type { ResolveSource } from "../completion/source.ts";
import {
  ColorThemeKind,
  Diagnostic,
  DiagnosticSeverity,
  languages,
  Range,
  Uri,
  window,
  workspace,
  type DecorationOptions,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { inputProblems } from "../validation/input-problems.ts";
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
import { iconImage } from "../icons/icon-drawings.ts";
import { iconReferences } from "../icons/icon-position.ts";
import { registerIconCompletion } from "../icons/icon-completion.ts";

export function registerYamlEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
  resolve: ResolveSource,
) {
  const problems = languages.createDiagnosticCollection("spook");
  const icons = window.createTextEditorDecorationType({});
  const timers = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  let connected: Remote | undefined;
  const triggerIssues = registerTriggerTools(context, lookup);
  const checks = registerTemplateChecks(context, lookup);

  function paint(doc: TextDocument, decorations: DecorationOptions[]) {
    for (const editor of window.visibleTextEditors)
      if (editor.document === doc) editor.setDecorations(icons, decorations);
  }

  async function preview(doc: TextDocument) {
    const current = dataFor(doc)?.icons;
    if (!current) {
      paint(doc, []);
      return;
    }
    const version = doc.version;
    const refs = iconReferences(doc.getText());
    const paths = await current(refs.map((ref) => ref.name)).catch(
      () => undefined,
    );
    if (
      doc.isClosed ||
      doc.version !== version ||
      current !== dataFor(doc)?.icons
    )
      return;
    const theme = window.activeColorTheme.kind;
    const dark =
      theme === ColorThemeKind.Dark || theme === ColorThemeKind.HighContrast;
    const decorations: DecorationOptions[] = [];
    for (const { name, start, end } of refs) {
      const image = iconImage(paths?.get(name), dark);
      if (!image) continue;
      decorations.push({
        range: new Range(doc.positionAt(start), doc.positionAt(end)),
        renderOptions: {
          before: {
            contentIconPath: Uri.parse(image),
            margin: "0 0.4em 0 0",
            width: "1em",
            height: "1em",
          },
        },
      });
    }
    paint(doc, decorations);
  }

  function refreshIcons() {
    const docs = new Set(
      window.visibleTextEditors.map((editor) => editor.document),
    );
    for (const doc of docs) if (lookup(doc.uri)) void preview(doc);
  }

  function check(doc: TextDocument) {
    const draft = lookup(doc.uri);
    if (!draft) return;
    const text = doc.getText();
    const issues = diagnostics(text, draft.kind);
    function diagnostic(
      { start, end, message }: (typeof issues)[number],
      severity: DiagnosticSeverity,
    ) {
      const issue = new Diagnostic(
        new Range(doc.positionAt(start), doc.positionAt(end)),
        message,
        severity,
      );
      issue.source = "Spook";
      return issue;
    }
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
    void inputProblems(
      text,
      (name, scope) =>
        scope === "action"
          ? data.schema(name)
          : data.platforms.schema(scope, name),
      cancelled,
    ).then((warnings) => {
      if (!cancelled())
        problems.set(doc.uri, [
          ...local,
          ...warnings.map((issue) =>
            diagnostic(issue, DiagnosticSeverity.Warning),
          ),
        ]);
    });
  }

  function cancel(doc: TextDocument) {
    clearTimeout(timers.get(doc));
    timers.delete(doc);
  }

  context.subscriptions.push(
    problems,
    icons,
    registerColors(),
    registerIconCompletion(resolve),
    registerOutline(lookup),
    registerSelection(),
    registerPathCommands(),
    registerInputFixes(lookup, dataFor),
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
    window.onDidChangeVisibleTextEditors(refreshIcons),
    window.onDidChangeActiveColorTheme(refreshIcons),
    {
      dispose() {
        for (const doc of timers.keys()) cancel(doc);
      },
    },
  );
  return (remote?: Remote) => {
    connected = remote;
    checks(remote);
    refreshIcons();
    for (const doc of workspace.textDocuments)
      if (doc.uri.scheme === "spook") check(doc);
  };
}
