import {
  CompletionItem,
  CompletionItemKind,
  type CompletionItemProvider,
  MarkdownString,
  SnippetString,
} from "vscode";

import { t } from "../../i18n.ts";
import { documentationUrl } from "../home/documentation.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { tagChoices } from "./authoring/configuration-tag.ts";
import { tagPosition } from "./authoring/tag-position.ts";
import { includeChoices } from "./includes/completion.ts";
import { blueprintDomain } from "./paths.ts";
import { secretSuggestions } from "./secret-editor.ts";
import { readTags } from "./tags.ts";
import { type configurationProjects, folderOf } from "./workspace.ts";

// A tag like !include, and after it a path or the key of a secret.
export function tagCompletion(
  projects: ReturnType<typeof configurationProjects>,
): CompletionItemProvider {
  return {
    async provideCompletionItems(doc, position, token) {
      if (!folderOf(doc.uri) || !doc.lineAt(position).text.includes("!"))
        return;
      const source = await projects.get(doc);
      if (!source || token.isCancellationRequested) return;
      const text = doc.getText();
      const tag = tagPosition(text, doc.offsetAt(position));
      if (tag) {
        const addSpace = !tag.hasValue && !/[ \t]/.test(text[tag.end] ?? "");
        return tagChoices(!!blueprintDomain(source.path)).map(
          ({ name, title, description, docs }) => {
            const item = new CompletionItem(name, CompletionItemKind.Keyword);
            item.range = rangeOf(doc, tag);
            item.insertText = name + (addSpace ? " " : "");
            item.detail = title;
            item.documentation = new MarkdownString()
              .appendText(description)
              .appendMarkdown(
                "\n\n[Home Assistant documentation](" +
                  documentationUrl(docs) +
                  ")",
              );
            if (addSpace && name !== "!env_var")
              item.command = {
                command: "editor.action.triggerSuggest",
                title: t("Suggest a value"),
              };
            return item;
          },
        );
      }
      const tags = readTags(text, doc.offsetAt(position));
      if (tags.secrets[0])
        return secretSuggestions(doc, source, tags.secrets[0]);
      const ref = tags.includes[0];
      if (!ref) return;
      const items = await includeChoices(
        source.data,
        source.path,
        text,
        doc.offsetAt(position),
        ref,
      ).catch(() => []);
      if (!source.current() || token.isCancellationRequested) return;
      return items.map(
        ({ label, directory, start, end, insert, trailing, filter }) => {
          const item = new CompletionItem(
            label,
            directory ? CompletionItemKind.Folder : CompletionItemKind.File,
          );
          item.range = rangeOf(doc, { start, end });
          item.insertText = trailing
            ? new SnippetString()
                .appendText(insert)
                .appendTabstop(0)
                .appendText(trailing)
            : insert;
          item.filterText = filter;
          if (directory)
            item.command = {
              command: "editor.action.triggerSuggest",
              title: t("Suggest paths in this folder"),
            };
          return item;
        },
      );
    },
  };
}
