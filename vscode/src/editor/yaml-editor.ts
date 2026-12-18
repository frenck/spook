import {
  ColorThemeKind,
  Diagnostic,
  languages,
  Range,
  TextEdit,
  Uri,
  window,
  workspace,
  type DecorationOptions,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../connection/session.ts";
import { registerColors } from "./colors.ts";
import { diagnostics } from "./diagnostics.ts";
import type { Draft } from "./draft.ts";
import { formatYaml } from "./format.ts";
import { iconImage, iconPaths, iconReferences } from "./mdi.ts";

export function registerYamlEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
) {
  const problems = languages.createDiagnosticCollection("spook");
  const icons = window.createTextEditorDecorationType({});
  const timers = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  let source: { home: string; load: ReturnType<typeof iconPaths> } | undefined;

  function paint(doc: TextDocument, decorations: DecorationOptions[]) {
    for (const editor of window.visibleTextEditors)
      if (editor.document === doc) editor.setDecorations(icons, decorations);
  }

  async function preview(doc: TextDocument) {
    const current = source;
    if (!current || lookup(doc.uri)?.home !== current.home) {
      paint(doc, []);
      return;
    }
    const version = doc.version;
    const refs = iconReferences(doc.getText());
    const paths = await current
      .load(refs.map((ref) => ref.name))
      .catch(() => undefined);
    if (doc.isClosed || doc.version !== version || current !== source) return;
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
    const issues = diagnostics(doc.getText(), draft.kind);
    problems.set(
      doc.uri,
      issues.map(({ start, end, message }) => {
        const issue = new Diagnostic(
          new Range(doc.positionAt(start), doc.positionAt(end)),
          message,
        );
        issue.source = "Spook";
        return issue;
      }),
    );
  }

  function cancel(doc: TextDocument) {
    clearTimeout(timers.get(doc));
    timers.delete(doc);
  }

  context.subscriptions.push(
    problems,
    icons,
    registerColors(),
    languages.registerDocumentFormattingEditProvider(
      { scheme: "spook" },
      {
        provideDocumentFormattingEdits(doc) {
          const text = doc.getText();
          const formatted = formatYaml(text);
          if (!formatted || formatted === text) return [];
          return [
            TextEdit.replace(
              new Range(doc.positionAt(0), doc.positionAt(text.length)),
              formatted,
            ),
          ];
        },
      },
    ),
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
        source = undefined;
        for (const doc of timers.keys()) cancel(doc);
      },
    },
  );
  return (remote?: Remote) => {
    source = remote?.client.result.capabilities.includes("mdi.paths")
      ? { home: remote.home, load: iconPaths(remote.client) }
      : undefined;
    refreshIcons();
  };
}
