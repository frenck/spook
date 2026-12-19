import { languages, SemanticTokensBuilder, SemanticTokensLegend } from "vscode";
import type { ConfigurationFile } from "../file-providers.ts";
import { templateTokens, tokenTypes } from "./tokens.ts";

export function registerConfigurationHighlighting(local?: ConfigurationFile) {
  const selector =
    local?.selector ??
    [
      "spook",
      "spook-merge",
      "spook-saved",
      "spook-trace",
      "spook-run-diff",
    ].map((scheme) => ({ scheme, language: "yaml" }));
  return languages.registerDocumentSemanticTokensProvider(
    selector,
    {
      async provideDocumentSemanticTokens(doc, token) {
        if (doc.isClosed || token.isCancellationRequested) return;
        if (local && !(await local.source(doc))) return;
        if (token.isCancellationRequested) return;
        const builder = new SemanticTokensBuilder();
        for (const { start, length, type } of templateTokens(doc)) {
          const position = doc.positionAt(start);
          builder.push(
            position.line,
            position.character,
            length,
            tokenTypes.indexOf(type),
            0,
          );
        }
        return builder.build();
      },
    },
    new SemanticTokensLegend([...tokenTypes]),
  );
}
