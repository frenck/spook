import { CompletionItem, CompletionItemKind, languages, Range } from "vscode";
import type { ConfigurationFile } from "../../configuration/file-providers.ts";
import { configurationYaml } from "../../configuration/sections.ts";
import { aliasAnalysis } from "./aliases.ts";

export function registerAliasCompletion(local: ConfigurationFile) {
  return languages.registerCompletionItemProvider(
    local.selector,
    {
      async provideCompletionItems(doc, position, token) {
        if (
          !/\*[\w-]*$/.test(
            doc.lineAt(position).text.slice(0, position.character),
          )
        )
          return;
        const version = doc.version;
        const source = await local.source(doc);
        if (
          !source?.current() ||
          version !== doc.version ||
          token.isCancellationRequested
        )
          return;
        const syntax = configurationYaml(doc);
        const offset = doc.offsetAt(position);
        if (
          syntax.errors.some(
            (error) =>
              error.code !== "BAD_ALIAS" || error.pos[0] !== offset - 1,
          )
        )
          return;
        return aliasAnalysis(syntax, offset).choices.map(
          ({ name, definition, start, end }) => {
            const item = new CompletionItem(name, CompletionItemKind.Reference);
            item.range = new Range(doc.positionAt(start), doc.positionAt(end));
            item.detail =
              "YAML anchor · line " + (doc.positionAt(definition).line + 1);
            return item;
          },
        );
      },
    },
    "*",
  );
}
