import {
  type DecorationOptions,
  DiagnosticSeverity,
  Disposable,
  extensions,
  languages,
  Range,
  type TextDocument,
  type TextEditor,
  ThemeColor,
  window,
  workspace,
} from "vscode";

import { t } from "../../../i18n.ts";
import { compact } from "../../hover/hover-card.ts";
import type { LineEnds } from "../../live/line-ends.ts";
import { noteCode } from "../../roundtrip/losses.ts";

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
    // No problem, but worth a quiet word: the comment is gone after a save.
    const note = diagnostic.code === noteCode;
    if (
      severity !== DiagnosticSeverity.Error &&
      (errorsOnly || (severity !== DiagnosticSeverity.Warning && !note))
    )
      continue;
    const { character } = range.start;
    const { line } = note ? range.end : range.start;
    if (line < 0 || line >= doc.lineCount) continue;
    const previous = lines.get(line);
    if (
      previous &&
      (previous.severity < severity ||
        (previous.severity === severity && previous.column <= character))
    )
      continue;
    const text = note
      ? t("Home Assistant won’t keep this")
      : compact(message.replace(/\p{Cf}/gu, ""), 120);
    if (text) lines.set(line, { severity, column: character, text });
  }

  return Array.from(lines, ([line, { severity, text }]) => {
    const end = doc.lineAt(line).range.end;
    const [color, contentText] =
      severity === DiagnosticSeverity.Error
        ? ["editorError.foreground", t("Error · {0}", text)]
        : severity === DiagnosticSeverity.Warning
          ? ["editorWarning.foreground", t("Warning · {0}", text)]
          : ["descriptionForeground", text];
    return {
      range: new Range(end, end),
      renderOptions: {
        after: {
          margin: "0 0 0 2em",
          color: new ThemeColor(color),
          contentText,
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

export function registerInlineDiagnostics(ends: LineEnds): Disposable {
  const decoration = window.createTextEditorDecorationType({});
  const painted = new WeakMap<TextEditor, string>();

  function refresh(changed?: Set<string>) {
    const installed = !!extensions.getExtension("usernamehw.errorlens");
    const cache = new Map<TextDocument, DecorationOptions[]>();
    for (const editor of window.visibleTextEditors) {
      const doc = editor.document;
      const key = doc.uri.toString();
      if (changed && !changed.has(key)) continue;
      let marks = cache.get(doc);
      if (!marks) {
        const shown = workspace
          .getConfiguration("spook.checks", doc)
          .get<string>("besideLine", "all");
        const errorLens = installed && errorLensMessages(doc);
        const found =
          (shown !== "off" || errorLens) && !doc.isClosed
            ? messages(doc, shown === "errors" && !errorLens)
            : [];

        // Error Lens writes behind the same lines, so they are taken either way.
        ends.claim(
          doc,
          "problem",
          found.map(({ range }) => range.start.line),
        );
        marks = errorLens ? [] : found;
        cache.set(doc, marks);
      }

      // Drawing the same messages again makes them blink.
      const next = JSON.stringify(marks);
      if ((painted.get(editor) ?? "[]") === next) continue;
      painted.set(editor, next);
      editor.setDecorations(decoration, marks);
    }
  }

  refresh();
  return Disposable.from(
    decoration,
    languages.onDidChangeDiagnostics(({ uris }) => {
      refresh(new Set(uris.map((uri) => uri.toString())));
    }),
    window.onDidChangeVisibleTextEditors(() => refresh()),
    extensions.onDidChange(() => refresh()),
    workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("spook.checks.besideLine") ||
        event.affectsConfiguration("errorLens.enabled") ||
        event.affectsConfiguration("errorLens.messageEnabled")
      )
        refresh();
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length) return;
      // The checks hear of this edit too, and first take away or move what it
      // touched. Their own event only follows a moment later.
      queueMicrotask(() => refresh(new Set([document.uri.toString()])));
    }),
  );
}
