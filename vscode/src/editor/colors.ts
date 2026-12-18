import {
  Color,
  ColorInformation,
  ColorPresentation,
  languages,
  Range,
  TextEdit,
  type Disposable,
  type TextDocument,
} from "vscode";
import {
  colorText,
  colorValues,
  type ColorValue,
  type RGB,
} from "./color-values.ts";

export function registerColors(): Disposable {
  // VS Code asks for presentations repeatedly as the picker moves.
  const cache = new WeakMap<
    TextDocument,
    { version: number; colors: ColorValue[] }
  >();
  function colors(doc: TextDocument) {
    const cached = cache.get(doc);
    if (cached?.version === doc.version) return cached.colors;
    const values = colorValues(doc.getText());
    cache.set(doc, { version: doc.version, colors: values });
    return values;
  }
  return languages.registerColorProvider(
    { scheme: "spook" },
    {
      provideDocumentColors(doc) {
        return colors(doc).map(
          ({ start, end, rgb: [r, g, b] }) =>
            new ColorInformation(
              new Range(doc.positionAt(start), doc.positionAt(end)),
              new Color(r / 255, g / 255, b / 255, 1),
            ),
        );
      },
      provideColorPresentations(color, { document, range }) {
        const start = document.offsetAt(range.start);
        const end = document.offsetAt(range.end);
        const value = colors(document).find(
          (v) => v.start === start && v.end === end,
        );
        if (!value) return [];
        const rgb: RGB = [
          Math.round(color.red * 255),
          Math.round(color.green * 255),
          Math.round(color.blue * 255),
        ];
        const text = colorText(document.getText(), value, rgb);
        const presentation = new ColorPresentation(
          value.channels ? `rgb(${rgb.join(", ")})` : text.slice(1, -1),
        );
        presentation.textEdit = TextEdit.replace(range, text);
        return [presentation];
      },
    },
  );
}
