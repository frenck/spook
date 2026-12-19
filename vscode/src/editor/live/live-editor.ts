import {
  Range,
  ThemeColor,
  window,
  workspace,
  type DecorationOptions,
  type ExtensionContext,
  type TextDocument,
  Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";
import { cardMarkdown } from "../completion/hover-markdown.ts";
import { LiveDraft } from "./live-draft.ts";

const colors = {
  quiet: "descriptionForeground",
  flash: "editorInfo.foreground",
};

export function registerLiveEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
) {
  const conditionIcon = (name: "pass" | "fail") =>
    window.createTextEditorDecorationType({
      gutterIconPath: Uri.joinPath(
        context.extensionUri,
        "media",
        `${name}.svg`,
      ),
      gutterIconSize: "contain",
    });
  const pass = conditionIcon("pass");
  const fail = conditionIcon("fail");
  const annotations = window.createTextEditorDecorationType({});
  const flash = window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new ThemeColor("editor.findMatchHighlightBackground"),
  });
  type View = { live: LiveDraft; timer?: ReturnType<typeof setTimeout> };
  const views = new Map<TextDocument, View>();
  let remote: Remote | undefined;

  function paint(doc: TextDocument) {
    const view = views.get(doc);
    const draft = lookup(doc.uri);
    const local = doc.isDirty || !!draft?.snapshot;
    const conditions: Record<"pass" | "fail", DecorationOptions[]> = {
      pass: [],
      fail: [],
    };
    const labels: DecorationOptions[] = [];
    const highlights: DecorationOptions[] = [];
    if (view && !view.timer) {
      for (const indicator of view.live.indicators) {
        const { line, endLine, templateRange, tone, text } = indicator;
        if (endLine >= doc.lineCount) continue;
        if (templateRange) {
          const [start, end] = templateRange;
          const hoverMessage = cardMarkdown({
            kind: "template",
            title: local ? "Draft template" : "Template result",
            value: text,
          });
          labels.push({
            range: new Range(doc.positionAt(start), doc.positionAt(end)),
            hoverMessage,
          });
          continue;
        }
        const range = doc.lineAt(line).range;
        const contentText = local ? `Draft · ${text}` : text;
        if (tone === "pass" || tone === "fail") {
          conditions[tone].push({
            range,
            hoverMessage: cardMarkdown({
              kind: tone,
              title: text,
              value: local ? "Draft" : undefined,
            }),
          });
          continue;
        }
        labels.push({
          range,
          renderOptions: {
            after: {
              contentText,
              margin: "0 0 0 2em",
              color: new ThemeColor(colors[tone]),
            },
          },
        });
        if (tone === "flash")
          highlights.push({ range: range.union(doc.lineAt(endLine).range) });
      }
    }
    for (const editor of window.visibleTextEditors) {
      if (editor.document !== doc) continue;
      editor.setDecorations(pass, conditions.pass);
      editor.setDecorations(fail, conditions.fail);
      editor.setDecorations(annotations, labels);
      editor.setDecorations(flash, highlights);
    }
  }

  function remove(doc: TextDocument) {
    const view = views.get(doc);
    if (!view) return;
    clearTimeout(view.timer);
    view.live.dispose();
    views.delete(doc);
    paint(doc);
  }

  const previews = () =>
    workspace.getConfiguration("spook.templates").get("preview", true);

  function sync() {
    const visible = new Set(
      window.visibleTextEditors.map((editor) => editor.document),
    );
    for (const doc of views.keys()) if (!visible.has(doc)) remove(doc);
    if (!remote) return;
    for (const doc of visible) {
      const draft = lookup(doc.uri);
      if (!draft || draft.kind === "dashboard" || draft.home !== remote.home)
        continue;
      if (views.has(doc)) {
        paint(doc);
        continue;
      }
      const live = new LiveDraft(remote.client, () => paint(doc));
      views.set(doc, { live });
      live.update(doc.getText(), previews());
    }
  }

  function changeHome(next?: Remote) {
    for (const doc of views.keys()) remove(doc);
    remote = next;
    sync();
  }

  context.subscriptions.push(
    window.onDidChangeVisibleTextEditors(sync),
    workspace.onDidCloseTextDocument(remove),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.templates.preview"))
        for (const [doc, view] of views)
          view.live.update(doc.getText(), previews());
    }),
    workspace.onDidSaveTextDocument((doc) => {
      if (views.has(doc)) paint(doc);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const view = views.get(document);
      if (!view || !contentChanges.length) return;
      clearTimeout(view.timer);
      view.timer = setTimeout(() => {
        view.timer = undefined;
        view.live.update(document.getText(), previews());
      }, 250);
      paint(document);
    }),
    { dispose: () => changeHome() },
    pass,
    fail,
    annotations,
    flash,
  );
  return { changeHome, paint };
}
