import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  Hover,
  languages,
  MarkdownString,
  Range,
  SnippetString,
} from "vscode";

import { t } from "../../../i18n.ts";
import { hoverContents } from "../../hover/hover-markdown.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import type { BlueprintHome } from "../blueprints/editor.ts";
import type { ConfigurationFile } from "../file-providers.ts";
import { automationIdKey, idItem, withNewId } from "../ids/completion.ts";
import type { ConfigurationSource } from "../workspace.ts";
import { authoring } from "./analysis.ts";
import {
  configurationKey,
  configurationSuggestions,
} from "./configuration-key.ts";
import { configurationTag } from "./configuration-tag.ts";
import { customizeHelp } from "./customize-help.ts";
import { integrationValues } from "./integration-values.ts";
import { registerPhrases } from "./phrase-providers.ts";
import { templateSnippets } from "./template-snippets.ts";

function context({ data, path }: ConfigurationSource) {
  return data.area(path) ?? "fragment";
}

export function registerAuthoring(
  local: ConfigurationFile,
  live: BlueprintHome,
) {
  return Disposable.from(
    registerPhrases(local),
    languages.registerCompletionItemProvider(
      local.selector,
      {
        async provideCompletionItems(doc, position, token) {
          const source = await local.source(doc);
          if (!source?.current() || token.isCancellationRequested) return;
          const area = context(source);
          const offset = doc.offsetAt(position);
          const targets = await customizeHelp(
            { doc, offset, area },
            token,
            live,
            source.current,
            false,
          );
          if (!source.current() || token.isCancellationRequested) return;
          if (Array.isArray(targets)) return targets;
          const id = idItem(doc, offset, area);
          if (id) return [id];
          const line = doc.lineAt(position.line).text;
          const typed =
            /[\w-]*$/.exec(line.slice(0, position.character))?.[0] ?? "";
          const suffix = line.slice(position.character);
          // Only integration values replace the entire token under the cursor.
          const inside = /^[\w-]/.test(suffix);
          const sections = inside
            ? []
            : authoring(doc, source.data.area(source.path), source.path);
          const values =
            sections.map((section) => section.values?.(offset)).find(Boolean) ??
            integrationValues(doc.getText(), offset, area);
          if (values) {
            return values.items.map(({ label, insert }) => {
              const item = new CompletionItem(label, CompletionItemKind.Value);
              item.range = rangeOf(doc, values);
              item.insertText = insert;
              item.filterText = values.quote + label;
              item.detail = "Home Assistant · " + values.key;
              return item;
            });
          }
          if (inside) return;
          const candidates = configurationSuggestions(
            doc.getText(),
            offset,
            area,
          );
          const items = candidates.length
            ? candidates
            : (sections
                .map((result) => result.suggestions(offset))
                .find((values) => values.length) ??
              automationIdKey(doc, offset, area));
          const snippets = templateSnippets(
            doc.getText(),
            offset,
            area,
            candidates,
          ).map(({ label, start, insert }) => {
            const item = new CompletionItem(label, CompletionItemKind.Snippet);
            item.range = new Range(doc.positionAt(start), position);
            item.keepWhitespace = true;
            item.insertText = new SnippetString(insert);
            item.filterText = label.split(" ")[0];
            if (item.filterText === "use_blueprint")
              item.command = {
                command: "editor.action.triggerSuggest",
                title: t("Choose a template blueprint"),
              };
            return item;
          });
          return snippets.concat(
            items.map(({ key, description, isId }) => {
              const item = new CompletionItem(key, CompletionItemKind.Property);
              item.range = new Range(
                doc.positionAt(offset - typed.length),
                position,
              );
              item.insertText = key + (/^\s*:/.test(suffix) ? "" : ": ");
              item.documentation = description;
              if (isId && item.insertText === key + ": ") withNewId(item, key);
              if (
                key === "unit_of_measurement" &&
                item.insertText === key + ": "
              )
                item.command = {
                  command: "editor.action.triggerSuggest",
                  title: t("Suggest units"),
                };
              item.detail = "Home Assistant";
              return item;
            }),
          );
        },
      },
      " ",
      "-",
      ".",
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
          return new Hover(hoverContents(field.card), rangeOf(doc, field));
        const target = await customizeHelp(
          { doc, offset, area: context(source) },
          token,
          live,
          source.current,
          true,
        );
        if (!source.current() || token.isCancellationRequested) return;
        if (target && !Array.isArray(target)) return target;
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
          return new Hover(body, rangeOf(doc, field));
        }
      },
    }),
  );
}
