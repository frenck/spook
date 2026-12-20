import {
  ColorThemeKind,
  MarkdownString,
  Range,
  Uri,
  window,
  workspace,
  type DecorationOptions,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { ResolveSource } from "../completion/source.ts";
import { folderOf } from "../configuration/workspace.ts";
import { iconImage } from "./icon-drawings.ts";
import { iconReferences } from "./icon-position.ts";

export function iconTooltip(
  id: string,
  image: string | undefined,
  keywords: string[] = [],
) {
  const content = new MarkdownString(image ? `![](${image}) ` : "");
  content.appendMarkdown("**").appendText(id).appendMarkdown("**");
  if (keywords.length)
    content.appendMarkdown("\n\n").appendText(keywords.slice(0, 5).join(" · "));
  return content;
}

export function registerIconPreview(
  context: ExtensionContext,
  resolve: ResolveSource,
) {
  const icons = window.createTextEditorDecorationType({});
  const requests = new WeakMap<TextDocument, symbol>();
  function paint(doc: TextDocument, decorations: DecorationOptions[]) {
    for (const editor of window.visibleTextEditors)
      if (editor.document === doc) editor.setDecorations(icons, decorations);
  }

  async function preview(doc: TextDocument) {
    const request = Symbol();
    requests.set(doc, request);
    if (
      !workspace.getConfiguration("spook.icons", doc.uri).get("preview", true)
    ) {
      paint(doc, []);
      return;
    }
    const source = await resolve(doc, 0);
    if (requests.get(doc) !== request) return;
    if (!source?.data?.icons || !source.current()) {
      paint(doc, []);
      return;
    }

    const refs = iconReferences(doc.getText());
    const paths = refs.length
      ? await source.data
          .icons(refs.map((ref) => ref.name))
          .catch(() => undefined)
      : undefined;
    if (requests.get(doc) !== request || !source.current()) return;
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
    for (const doc of docs)
      if (doc.uri.scheme === "spook" || folderOf(doc.uri)) void preview(doc);
  }

  context.subscriptions.push(
    icons,
    window.onDidChangeVisibleTextEditors(refreshIcons),
    window.onDidChangeActiveColorTheme(refreshIcons),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.icons.preview")) refreshIcons();
    }),
  );
  return { preview, refreshIcons };
}
