import {
  Disposable,
  languages,
  SemanticTokensBuilder,
  SemanticTokensLegend,
  workspace,
} from "vscode";

import type { ConfigurationFile } from "../file-providers.ts";
import { flowContext } from "../package-scope.ts";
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
    ].flatMap((scheme) =>
      ["yaml", "spook-yaml"].map((language) => ({ scheme, language })),
    );
  let registration: Disposable | undefined;
  function unregister() {
    registration?.dispose();
    registration = undefined;
  }
  function refresh() {
    // Returning no tokens would still displace another YAML provider.
    if (
      !workspace
        .getConfiguration("spook.templates")
        .get("semanticHighlighting", true)
    )
      return unregister();
    if (registration) return;
    const provider: Disposable =
      languages.registerDocumentSemanticTokensProvider(
        selector,
        {
          async provideDocumentSemanticTokens(doc, token) {
            if (
              registration !== provider ||
              doc.isClosed ||
              token.isCancellationRequested
            )
              return;
            const version = doc.version;
            const source = await local?.source(doc);
            if (local && !source) return;
            if (
              registration !== provider ||
              doc.isClosed ||
              doc.version !== version ||
              token.isCancellationRequested
            )
              return;
            const builder = new SemanticTokensBuilder();
            for (const { start, length, type } of templateTokens(
              doc,
              source && flowContext(source),
            )) {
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
    registration = provider;
  }
  refresh();
  return Disposable.from(
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.templates.semanticHighlighting"))
        refresh();
    }),
    new Disposable(unregister),
  );
}
