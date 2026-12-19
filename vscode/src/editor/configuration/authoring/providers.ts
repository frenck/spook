import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  Hover,
  languages,
  MarkdownString,
  Range,
} from "vscode";
import type { ConfigurationSource } from "../workspace.ts";
import type { ConfigurationFile } from "../file-providers.ts";

import { configurationTag } from "./configuration-tag.ts";
import {
  configurationKey,
  configurationSuggestions,
} from "./configuration-key.ts";
import { hoverContents } from "../../hover/hover-markdown.ts";
import { authoring } from "./analysis.ts";

function context({ data, path }: ConfigurationSource) {
  return data.area(path) ?? "fragment";
}

export function registerAuthoring(local: ConfigurationFile) {
  return Disposable.from(
    languages.registerCompletionItemProvider(
      local.selector,
      {
        async provideCompletionItems(doc, position, token) {
          const source = await local.source(doc);
          if (!source?.current() || token.isCancellationRequested) return;
          const area = context(source);
          const offset = doc.offsetAt(position);
          const line = doc.lineAt(position.line).text;
          const match = /[\w-]*$/.exec(line.slice(0, position.character))!;
          const suffix = line.slice(position.character);
          if (/^[\w-]/.test(suffix)) return;
          const candidates = configurationSuggestions(
            doc.getText(),
            offset,
            area,
          );
          const items = candidates.length
            ? candidates
            : authoring(doc, source.data.area(source.path), source.path)
                .map((result) => result.suggestions(offset))
                .find((values) => values.length);
          if (!items) return;

          return items.map(({ key, description }) => {
            const item = new CompletionItem(key, CompletionItemKind.Property);
            item.range = new Range(
              doc.positionAt(offset - match[0].length),
              position,
            );
            item.insertText = key + (/^\s*:/.test(suffix) ? "" : ": ");
            item.documentation = description;
            item.detail = "Home Assistant";
            return item;
          });
        },
      },
      " ",
      "-",
    ),
    languages.registerHoverProvider(local.selector, {
      async provideHover(doc, position, token) {
        const source = await local.source(doc);
        if (!source?.current() || token.isCancellationRequested) return;
        const offset = doc.offsetAt(position);
        const text = doc.getText();
        const field =
          configurationTag(text, offset) ??
          configurationKey(text, offset, context(source));
        if (field)
          return new Hover(
            hoverContents(field.card),
            new Range(doc.positionAt(field.start), doc.positionAt(field.end)),
          );
        const analyses = authoring(
          doc,
          source.data.area(source.path),
          source.path,
        );
        for (const result of analyses) {
          const field = result.fields.find(
            (f) => f.start <= offset && offset < f.end,
          );
          if (!field) continue;
          const body = new MarkdownString("$(symbol-property) **", true);
          body
            .appendText(field.label)
            .appendMarkdown("**\n\n")
            .appendText(field.description);
          return new Hover(
            body,
            new Range(doc.positionAt(field.start), doc.positionAt(field.end)),
          );
        }
      },
    }),
  );
}
