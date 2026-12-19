import {
  Color,
  ColorInformation,
  ColorPresentation,
  languages,
  Range,
  TextEdit,
  type Disposable,
  type DocumentSelector,
  type CancellationToken,
  type TextDocument,
} from "vscode";
import type { configurationProjects } from "../configuration/workspace.ts";
import {
  colorText,
  colorValues,
  type ColorValue,
  type RGB,
} from "./color-values.ts";

type LocalFile = {
  projects: ReturnType<typeof configurationProjects>;
  doc: TextDocument;
  selector: DocumentSelector;
};

export function registerColors(local?: LocalFile): Disposable {
  // VS Code asks for presentations repeatedly as the picker moves.
  const cache = new WeakMap<
    TextDocument,
    { version: number; colors: ColorValue[] }
  >();
  async function colors(doc: TextDocument, token: CancellationToken) {
    if (token.isCancellationRequested || doc.isClosed) return [];
    if (local) {
      if (local.doc !== doc) return [];
      const source = await local.projects.get(doc);
      if (!source?.current() || token.isCancellationRequested) return [];
    }
    const cached = cache.get(doc);
    if (cached?.version === doc.version) return cached.colors;
    const values = colorValues(doc.getText());
    cache.set(doc, { version: doc.version, colors: values });
    return values;
  }
  return languages.registerColorProvider(
    local?.selector ?? { scheme: "spook" },
    {
      async provideDocumentColors(doc, token) {
        return (await colors(doc, token)).map(
          ({ start, end, rgb: [r, g, b] }) =>
            new ColorInformation(
              new Range(doc.positionAt(start), doc.positionAt(end)),
              new Color(r / 255, g / 255, b / 255, 1),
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
