import {
  type CancellationToken,
  Disposable,
  DocumentHighlight,
  DocumentHighlightKind,
  FoldingRange,
  FoldingRangeKind,
  languages,
  type Position,
  Range,
  type TextDocument,
} from "vscode";

import type { ResolveSource } from "../../completion/source.ts";
import { jinjaFiles, templateAround, templateSelector } from "../source.ts";
import { everyTag, type Tag } from "../tags.ts";
import { blockAt, templateBlocks } from "./blocks.ts";

// Which {% endif %} belongs to which {% if %}: show it, go there, fold it.
export function registerTemplateBlocks(resolve: ResolveSource): Disposable {
  async function at(
    doc: TextDocument,
    position: Position,
    token: CancellationToken,
  ) {
    if (!/[{%]/.test(doc.lineAt(position.line).text)) return;
    const cursor = doc.offsetAt(position);
    const source = await resolve(doc, cursor);
    if (token.isCancellationRequested || !source?.current()) return;
    const template = templateAround(source, cursor - source.start);
    const found = template && blockAt(template.source, template.at);
    if (!found) return;

    const { offsets } = template;
    const range = (start: number, end: number) =>
      new Range(
        doc.positionAt(source.start + offsets[start]),
        doc.positionAt(source.start + offsets[end]),
      );
    return {
      index: found.index,
      names: found.tags.map(({ name, nameStart }) =>
        range(nameStart, nameStart + name.length),
      ),
      tags: found.tags.map(({ start, end }) => range(start, end)),
    };
  }

  return Disposable.from(
    languages.registerDocumentHighlightProvider(templateSelector, {
      async provideDocumentHighlights(doc, position, token) {
        const block = await at(doc, position, token);
        return block?.names.map(
          (range) => new DocumentHighlight(range, DocumentHighlightKind.Text),
        );
      },
    }),
    languages.registerDefinitionProvider(templateSelector, {
      async provideDefinition(doc, position, token) {
        const block = await at(doc, position, token);
        if (!block) return;
        const { index, names, tags } = block;
        // From the start to the end, and from everything else to the start.
        const target = index ? 0 : names.length - 1;
        return [
          {
            originSelectionRange: names[index],
            targetUri: doc.uri,
            targetRange: tags[target],
            targetSelectionRange: names[target],
          },
        ];
      },
    }),
    languages.registerFoldingRangeProvider(jinjaFiles, {
      provideFoldingRanges(doc) {
        const text = doc.getText();
        const line = (offset: number) => doc.positionAt(offset).line;
        const folds: FoldingRange[] = [];
        // Leave the line of the next tag in view: {% else %} or {% endif %}.
        const between = (from: Tag, to: Tag) => {
          const [start, end] = [line(from.start), line(to.start) - 1];
          if (end > start) folds.push(new FoldingRange(start, end));
        };
        for (const tags of templateBlocks(text))
          for (let index = 1; index < tags.length; index++)
            between(tags[index - 1], tags[index]);
        for (const { kind, start, end, finished } of everyTag(text)) {
          if (kind !== "comment" || !finished || line(end) === line(start))
            continue;
          folds.push(
            new FoldingRange(line(start), line(end), FoldingRangeKind.Comment),
          );
        }
        return folds;
      },
    }),
  );
}
