import {
  ColorThemeKind,
  type DecorationOptions,
  type ExtensionContext,
  type TextDocument,
  type TextEditor,
  type TextEditorDecorationType,
  ThemeColor,
  Uri,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { LineEnds } from "./line-ends.ts";
import type { LineMark, liveMarks } from "./live-marks.ts";

const colors = {
  quiet: "descriptionForeground",
  flash: "editorInfo.foreground",
};

// What a mark does not know by itself: the text it is in, and the home that
// answered.
export type About = {
  // The text holds changes that are not what the home runs.
  local: boolean;
  practice?: boolean;
  // What the condition looked at, now or when the connection dropped.
  evidence: (mark: LineMark) => { label: string; value: string }[];
  source: (mark: LineMark) => string;
};

export function highContrast() {
  const theme = window.activeColorTheme.kind;
  return (
    theme === ColorThemeKind.HighContrast ||
    theme === ColorThemeKind.HighContrastLight
  );
}

// The answer first, then why, then where it comes from.
function hoverFor(mark: LineMark, { practice, evidence, source }: About) {
  const { icon, earlier, description } = mark;
  // A practice home has no now: what it reads never changes.
  const current = icon && !earlier && !practice;
  return cardMarkdown({
    kind: icon ?? mark.kind,
    title: current ? t("{0} now", description) : description,
    description: mark.rule,
    facts:
      icon || earlier
        ? [
            ...(icon ? evidence(mark) : []),
            { label: t("Live check"), value: source(mark) },
          ]
        : undefined,
  });
}

// Draws the live marks of a document, in every editor that shows it.
export function livePainter(context: ExtensionContext, ends: LineEnds) {
  const conditionIcon = (name: string) =>
    window.createTextEditorDecorationType({
      gutterIconPath: Uri.joinPath(
        context.extensionUri,
        "media",
        `${name}.svg`,
      ),
      gutterIconSize: "contain",
    });
  // A condition that does not pass is an answer, not an error. Red stays for
  // something broken. Without a connection, both step back into a dashed ring.
  const icons = {
    pass: conditionIcon("pass"),
    fail: conditionIcon("not-passed"),
    passEarlier: conditionIcon("pass-earlier"),
    failEarlier: conditionIcon("not-passed-earlier"),
  };
  const annotations = window.createTextEditorDecorationType({});
  const flash = window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new ThemeColor("editor.findMatchHighlightBackground"),
  });
  // High contrast themes draw little or no background, so outline the
  // triggered block with the theme's own contrast border instead.
  const contrastFlash = window.createTextEditorDecorationType({
    isWholeLine: true,
    outlineColor: new ThemeColor("contrastActiveBorder"),
    outlineStyle: "dashed",
    outlineWidth: "1px",
  });

  // VS Code draws a whole kind of mark again when it gets one, also the same.
  const drawn = new WeakMap<
    TextEditor,
    Map<TextEditorDecorationType, string>
  >();
  function draw(
    editor: TextEditor,
    kind: TextEditorDecorationType,
    options: DecorationOptions[],
  ) {
    const known =
      drawn.get(editor) ?? new Map<TextEditorDecorationType, string>();
    drawn.set(editor, known);
    // A MarkdownString keeps its text out of JSON.
    const next = JSON.stringify(options, (key, value: unknown) =>
      key === "hoverMessage" && mapping(value) ? value.value : value,
    );
    if ((known.get(kind) ?? "[]") === next) return;
    known.set(kind, next);
    editor.setDecorations(kind, options);
  }

  function paint(
    doc: TextDocument,
    marks: ReturnType<typeof liveMarks>,
    about: About,
  ) {
    const contrast = highContrast();
    const conditions: Record<keyof typeof icons, DecorationOptions[]> = {
      pass: [],
      fail: [],
      passEarlier: [],
      failEarlier: [],
    };
    const lines = marks.lines.filter((mark) => mark.endLine < doc.lineCount);
    ends.claim(
      doc,
      "live",
      lines.flatMap((mark) => (mark.label ? mark.line : [])),
    );
    const labels: DecorationOptions[] = [];
    const highlights: DecorationOptions[] = [];
    for (const mark of marks.templates) {
      labels.push({
        range: rangeOf(doc, mark),
        hoverMessage: cardMarkdown({
          kind: "template",
          title: about.local ? t("Draft template") : t("Template result"),
          value: mark.value,
          facts: mark.earlier
            ? [
                {
                  label: t("Live check"),
                  value: t("No connection since {0}.", mark.earlier),
                },
              ]
            : undefined,
        }),
      });
    }

    for (const mark of lines) {
      const range = doc.lineAt(mark.line).range;
      const hoverMessage = hoverFor(mark, about);
      const speaks = mark.label && ends.free(doc, "live", mark.line);
      const after = speaks
        ? {
            contentText: mark.label,
            margin: "0 0 0 2em",
            color: new ThemeColor(colors[mark.color]),
          }
        : undefined;
      if (mark.icon) {
        // Keep one gutter glyph. A separate range gives the whole YAML block
        // a hover without repeating the glyph on each input line.
        labels.push({
          range: range.union(doc.lineAt(mark.endLine).range),
          hoverMessage,
        });
        const icon = mark.earlier
          ? (`${mark.icon}Earlier` as const)
          : mark.icon;
        conditions[icon].push({
          range,
          renderOptions: after && { after },
        });
      } else {
        labels.push({ range, hoverMessage, renderOptions: { after } });
        if (mark.endLine > mark.line)
          labels.push({
            range: doc
              .lineAt(mark.line + 1)
              .range.union(doc.lineAt(mark.endLine).range),
            hoverMessage,
          });
      }
      if (mark.highlight)
        highlights.push({ range: range.union(doc.lineAt(mark.endLine).range) });
    }

    for (const editor of window.visibleTextEditors) {
      if (editor.document !== doc) continue;
      for (const icon of Object.keys(icons) as (keyof typeof icons)[])
        draw(editor, icons[icon], conditions[icon]);
      draw(editor, annotations, labels);
      draw(editor, contrast ? contrastFlash : flash, highlights);
      draw(editor, contrast ? flash : contrastFlash, []);
    }
  }

  const kinds = [...Object.values(icons), annotations, flash, contrastFlash];
  return {
    paint,
    dispose() {
      for (const kind of kinds) kind.dispose();
    },
  };
}
