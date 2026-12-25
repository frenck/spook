import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  DocumentHighlight,
  DocumentHighlightKind,
  type DocumentSelector,
  type ExtensionContext,
  Hover,
  languages,
  Location,
  type Position,
  Range,
  type TextDocument,
  type Uri,
  WorkspaceEdit,
} from "vscode";

import type { ConfigurationFile } from "../configuration/file-providers.ts";
import { flowContext } from "../configuration/package-scope.ts";
import { cachedAnalysis, documentSections } from "../configuration/sections.ts";
import type { Draft } from "../drafts/draft.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import { responsePosition } from "./response-variable.ts";
import { templateBinding, templateSource } from "./template-scope.ts";
import {
  type Binding,
  configurationVariables,
  variableAt,
  variableBindings,
  variableCard,
} from "./variable-references.ts";
import {
  planConfigurationRename,
  planVariableRename,
} from "./variable-rename.ts";

export function registerVariableTools(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
) {
  const cache = new WeakMap<
    TextDocument,
    { version: number; bindings: Binding[] }
  >();
  function at(doc: TextDocument, position: Position) {
    const kind = lookup(doc.uri)?.kind;
    if (!kind || kind === "dashboard") return;
    let data = cache.get(doc);
    if (data?.version !== doc.version) {
      data = {
        version: doc.version,
        bindings: variableBindings(doc.getText(), kind),
      };
      cache.set(doc, data);
    }
    return variableAt(data.bindings, doc.offsetAt(position));
  }

  const selector = { scheme: "spook" };
  context.subscriptions.push(
    languages.registerCompletionItemProvider(
      selector,
      {
        provideCompletionItems(doc, position) {
          const kind = lookup(doc.uri)?.kind;
          if (!kind || !doc.lineAt(position).text.includes("response_variable"))
            return;
          const span = responsePosition(
            doc.getText(),
            doc.offsetAt(position),
            kind,
          );
          if (!span) return;
          return span.variables.map((variable) => {
            const item = new CompletionItem(
              variable.name,
              CompletionItemKind.Variable,
            );
            item.detail = variable.detail;
            item.range = range(doc, span);
            return item;
          });
        },
      },
      " ",
      "'",
      '"',
    ),
    languages.registerRenameProvider(selector, {
      prepareRename(doc, position) {
        const match = at(doc, position);
        if (!match) return;
        return {
          range: range(doc, match.span),
          placeholder: match.binding.name,
        };
      },
      provideRenameEdits(doc, position, newName) {
        const kind = lookup(doc.uri)?.kind;
        if (!kind || !at(doc, position)) return;
        return renameEdit(
          doc,
          planVariableRename(
            doc.getText(),
            kind,
            doc.offsetAt(position),
            newName,
          ),
        );
      },
    }),
    navigation(selector, at),
  );
  return function definition(doc: TextDocument, position: Position) {
    return definitionAt(doc, at(doc, position));
  };
}

type Match = ReturnType<typeof variableAt>;

function range(doc: TextDocument, { start, end }: Binding["definition"]) {
  return new Range(doc.positionAt(start), doc.positionAt(end));
}

function renameEdit(
  doc: TextDocument,
  changes: ReturnType<typeof planVariableRename>,
) {
  const edit = new WorkspaceEdit();
  for (const change of changes)
    edit.replace(doc.uri, range(doc, change), change.text);
  return edit;
}

function definitionAt(doc: TextDocument, match: Match) {
  if (match && match.binding.definition !== match.span)
    return new Location(doc.uri, range(doc, match.binding.definition));
}

function navigation(
  selector: DocumentSelector,
  at: (doc: TextDocument, position: Position) => Match | Promise<Match>,
) {
  return Disposable.from(
    languages.registerReferenceProvider(selector, {
      async provideReferences(doc, position, options, token) {
        const binding = (await at(doc, position))?.binding;
        if (token.isCancellationRequested || !binding) return;
        const spans = options.includeDeclaration
          ? [binding.definition, ...binding.references]
          : binding.references;
        return spans.map((span) => new Location(doc.uri, range(doc, span)));
      },
    }),
    languages.registerDocumentHighlightProvider(selector, {
      async provideDocumentHighlights(doc, position, token) {
        const binding = (await at(doc, position))?.binding;
        if (token.isCancellationRequested || !binding) return;
        return [
          new DocumentHighlight(
            range(doc, binding.definition),
            DocumentHighlightKind.Write,
          ),
          ...binding.references.map(
            (span) =>
              new DocumentHighlight(
                range(doc, span),
                DocumentHighlightKind.Read,
              ),
          ),
        ];
      },
    }),
    languages.registerHoverProvider(selector, {
      async provideHover(doc, position, token) {
        const match = await at(doc, position);
        if (token.isCancellationRequested || !match) return;
        const line = doc.positionAt(match.binding.definition.start).line + 1;
        return new Hover(
          cardMarkdown(variableCard(match.binding, line)),
          range(doc, match.span),
        );
      },
    }),
  );
}

export function registerConfigurationVariables(local: ConfigurationFile) {
  const lookup = cachedAnalysis((doc, domain) =>
    configurationVariables(documentSections(doc, domain)),
  );

  async function at(doc: TextDocument, position: Position) {
    const version = doc.version;
    const source = await local.source(doc);
    if (!source?.current() || version !== doc.version) return;
    return lookup(doc, flowContext(source))(doc.offsetAt(position));
  }

  return Disposable.from(
    navigation(local.selector, at),
    languages.registerRenameProvider(local.selector, {
      async prepareRename(doc, position, token) {
        const match = await at(doc, position);
        if (token.isCancellationRequested || !match) return;
        return {
          range: range(doc, match.span),
          placeholder: match.binding.name,
        };
      },
      async provideRenameEdits(doc, position, newName, token) {
        const version = doc.version;
        const source = await local.source(doc);
        if (
          token.isCancellationRequested ||
          version !== doc.version ||
          !source?.current()
        )
          return;
        const offset = doc.offsetAt(position);
        const domain = flowContext(source);
        if (!lookup(doc, domain)(offset)) return;
        const changes = planConfigurationRename(doc, domain, offset, newName);
        if (changes) return renameEdit(doc, changes);
      },
    }),
    languages.registerDefinitionProvider(local.selector, {
      async provideDefinition(doc, position, token) {
        const match = await at(doc, position);
        if (token.isCancellationRequested) return;
        if (match) return definitionAt(doc, match);
        const version = doc.version;
        const source = await local.source(doc);
        if (
          !source?.current() ||
          version !== doc.version ||
          token.isCancellationRequested
        )
          return;
        const offset = doc.offsetAt(position);
        const scope = templateSource(
          doc,
          source.data.area(source.path),
          offset,
        );
        const definition = templateBinding(
          { ...scope, current: source.current },
          offset - scope.start,
        )?.definition;
        if (definition)
          return new Location(
            doc.uri,
            range(doc, {
              start: scope.start + definition.start,
              end: scope.start + definition.end,
            }),
          );
      },
    }),
  );
}
