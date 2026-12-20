import {
  Color,
  ColorInformation,
  ColorPresentation,
  languages,
  Range,
  TextEdit,
  workspace,
  type Disposable,
  type DocumentColorProvider,
  type CancellationToken,
  type TextDocument,
} from "vscode";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import {
  colorText,
  colorValues,
  type ColorValue,
  type RGB,
} from "./color-values.ts";

export function registerColors(local?: ConfigurationFile): Disposable {
  // VS Code asks for presentations repeatedly as the picker moves.
  const cache = new WeakMap<
    TextDocument,
    { version: number; area?: string; colors: ColorValue[] }
  >();
  function enabled(doc: TextDocument) {
    return workspace
      .getConfiguration("spook.colors", doc.uri)
      .get("preview", true);
  }
  async function colors(doc: TextDocument, token: CancellationToken) {
    if (token.isCancellationRequested || doc.isClosed || !enabled(doc))
      return [];
    const version = doc.version;
    const source = await local?.source(doc);
    if (
      (local && !source?.current()) ||
      doc.version !== version ||
      doc.isClosed ||
      token.isCancellationRequested ||
      !enabled(doc)
    )
      return [];
    const area = source?.data.area(source.path);
    const cached = cache.get(doc);
    if (cached?.version === version && cached.area === area)
      return cached.colors;
    const values = colorValues(doc.getText(), area);
    cache.set(doc, { version, area, colors: values });
    return values;
  }
  const provider: DocumentColorProvider = {
    async provideDocumentColors(doc, token) {
      return (await colors(doc, token)).map(
        ({ start, end, rgb: [r, g, b], alpha = 1 }) =>
          new ColorInformation(
            new Range(doc.positionAt(start), doc.positionAt(end)),
            new Color(r / 255, g / 255, b / 255, alpha),
          ),
      );
    },
    async provideColorPresentations(color, { document, range }, token) {
      const start = document.offsetAt(range.start);
      const end = document.offsetAt(range.end);
      const value = (await colors(document, token)).find(
        (v) => v.start === start && v.end === end,
      );
      if (!value) return [];
      const rgb: RGB = [
        Math.round(color.red * 255),
        Math.round(color.green * 255),
        Math.round(color.blue * 255),
      ];
      const text = colorText(document.getText(), value, rgb, color.alpha);
      const presentation = new ColorPresentation(
        value.alphaChannel
          ? `rgba(${text})`
          : value.channels
            ? `rgb(${rgb.join(", ")})`
            : text.slice(1, -1),
      );
      presentation.textEdit = TextEdit.replace(range, text);
      return [presentation];
    },
  };
  const selector = local?.selector ?? { scheme: "spook" };
  let registration = languages.registerColorProvider(selector, provider);
  // Color providers have no change event. Refresh our registration so VS Code
  // updates open editors without a text edit or touching other providers.
  const changes = workspace.onDidChangeConfiguration((event) => {
    if (!event.affectsConfiguration("spook.colors.preview")) return;
    registration.dispose();
    registration = languages.registerColorProvider(selector, provider);
  });
  return {
    dispose() {
      changes.dispose();
      registration.dispose();
    },
  };
}
