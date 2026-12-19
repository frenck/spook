import {
  Disposable,
  languages,
  Location,
  Range,
  type CancellationToken,
  type Position,
  type TextDocument,
} from "vscode";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import { projectUri } from "../configuration/workspace.ts";

export function registerScriptNavigation(local: ConfigurationFile) {
  async function locations(
    doc: TextDocument,
    position: Position,
    token: CancellationToken,
    mode: "definition" | "references" | "all",
  ) {
    const source = await local.source(doc);
    if (!source || token.isCancellationRequested) return;
    const matches = source.data.scriptLocations(
      source.path,
      doc.offsetAt(position),
      mode,
    );
    if (!matches.length) return;
    return matches.map(
      ({ path, start, end }) =>
        new Location(
          projectUri(source.folder, path),
          new Range(start.line - 1, start.col - 1, end.line - 1, end.col - 1),
        ),
    );
  }
  return Disposable.from(
    languages.registerDefinitionProvider(local.selector, {
      provideDefinition: (doc, pos, token) =>
        locations(doc, pos, token, "definition"),
    }),
    languages.registerReferenceProvider(local.selector, {
      provideReferences: (doc, pos, context, token) =>
        locations(
          doc,
          pos,
          token,
          context.includeDeclaration ? "all" : "references",
        ),
    }),
  );
}
