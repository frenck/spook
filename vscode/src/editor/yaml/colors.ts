import {
  Color,
  ColorInformation,
  ColorPresentation,
  languages,
  Range,
  TextEdit,
  type Disposable,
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
  async function colors(doc: TextDocument, token: CancellationToken) {
    if (token.isCancellationRequested || doc.isClosed) return [];
    const version = doc.version;
    const source = await local?.source(doc);
    if (
      (local && !source?.current()) ||
      doc.version !== version ||
      doc.isClosed ||
      token.isCancellationRequested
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
  return languages.registerColorProvider(
    local?.selector ?? { scheme: "spook" },
    {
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
    },
  );
}
