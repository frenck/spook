import { t } from "../../../i18n.ts";
import {
  DiagnosticSeverity,
  Disposable,
  extensions,
  languages,
  Range,
  ThemeColor,
  window,
  workspace,
  type DecorationOptions,
  type TextDocument,
  type TextEditor,
} from "vscode";
import { compact } from "../../hover/hover-card.ts";

function messages(doc: TextDocument, errorsOnly: boolean): DecorationOptions[] {
  const lines = new Map<
    number,
    { severity: DiagnosticSeverity; column: number; text: string }
  >();
  for (const diagnostic of languages.getDiagnostics(doc.uri)) {
    const { severity, source, range, message } = diagnostic;
    if (
      source !== "Spook" &&
      source !== "Spook templates" &&
      !(source === "Home Assistant" && doc.uri.scheme === "spook")
    )
      continue;
    if (
      severity !== DiagnosticSeverity.Error &&
      (errorsOnly || severity !== DiagnosticSeverity.Warning)
    )
      continue;
    const { line, character } = range.start;
    if (line < 0 || line >= doc.lineCount) continue;
    const previous = lines.get(line);
    if (
      previous &&
      (previous.severity < severity ||
        (previous.severity === severity && previous.column <= character))
    )
      continue;
    const text = compact(message.replace(/\p{Cf}/gu, ""), 120);
    if (text) lines.set(line, { severity, column: character, text });
  }

  return Array.from(lines, ([line, { severity, text }]) => {
    const end = doc.lineAt(line).range.end;
    const error = severity === DiagnosticSeverity.Error;
    return {
      range: new Range(end, end),
      renderOptions: {
        after: {
          margin: "0 0 0 2em",
          color: new ThemeColor(
            error ? "editorError.foreground" : "editorWarning.foreground",
          ),
          contentText: error
            ? t("Error · {0}", text)
            : t("Warning · {0}", text),
        },
      },
    };
  });
}

function errorLensMessages(doc: TextDocument) {
  // Activation can be delayed. Only an explicit opt-out is reliable here.
  const settings = workspace.getConfiguration("errorLens", doc);
  return (
    settings.get("enabled") !== false &&
    settings.get("messageEnabled") !== false
  );
}

export function registerInlineDiagnostics(): Disposable {
  const decoration = window.createTextEditorDecorationType({});
  const painted = new WeakSet<TextEditor>();
  const pending = new Set<string>();

  function refresh(changed?: Set<string>) {
    const installed = !!extensions.getExtension("usernamehw.errorlens");
    const cache = new Map<TextDocument, DecorationOptions[]>();
    for (const editor of window.visibleTextEditors) {
      const doc = editor.document;
      const key = doc.uri.toString();
      if (changed && !changed.has(key)) continue;
      let marks = cache.get(doc);
      if (!marks) {
        const settings = workspace.getConfiguration("spook", doc);
        const mode = settings.get<string>("inlineDiagnostics", "auto");
        const enabled =
          mode === "always" ||
          (mode === "auto" && (!installed || !errorLensMessages(doc)));
        marks =
          enabled && !doc.isClosed && !pending.has(key)
            ? messages(
                doc,
                settings.get<string>("inlineDiagnosticsSeverity", "all") ===
                  "errors",
              )
            : [];
        cache.set(doc, marks);
      }
      if (marks.length) painted.add(editor);
      else if (!painted.delete(editor)) continue;
      editor.setDecorations(decoration, marks);
    }
  }

  refresh();
  return Disposable.from(
    decoration,
    languages.onDidChangeDiagnostics(({ uris }) => {
      const changed = new Set(uris.map((uri) => uri.toString()));
      for (const key of changed) pending.delete(key);
      refresh(changed);
    }),
    window.onDidChangeVisibleTextEditors(() => refresh()),
    extensions.onDidChange(() => refresh()),
    workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("spook.inlineDiagnostics") ||
        event.affectsConfiguration("spook.inlineDiagnosticsSeverity") ||
        event.affectsConfiguration("errorLens.enabled") ||
        event.affectsConfiguration("errorLens.messageEnabled")
      )
        refresh();
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      // Diagnostics belong to the previous text until the provider updates.
      if (!contentChanges.length) return;
      const key = document.uri.toString();
      pending.add(key);
      for (const editor of window.visibleTextEditors)
        if (editor.document === document && painted.delete(editor))
          editor.setDecorations(decoration, []);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      pending.delete(doc.uri.toString());
    }),
  );
}
