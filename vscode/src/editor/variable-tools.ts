import {
  DocumentHighlight,
  DocumentHighlightKind,
  Hover,
  languages,
  Location,
  Range,
  type ExtensionContext,
  type Position,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Draft } from "./draft.ts";
import { cardMarkdown } from "./hover-markdown.ts";
import {
  variableAt,
  variableBindings,
  variableCard,
  type Binding,
} from "./variable-references.ts";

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

  function range(doc: TextDocument, { start, end }: Binding["definition"]) {
    return new Range(doc.positionAt(start), doc.positionAt(end));
  }

  const selector = { scheme: "spook" };
  context.subscriptions.push(
    languages.registerReferenceProvider(selector, {
      provideReferences(doc, position, options) {
        const binding = at(doc, position)?.binding;
        if (!binding) return;
        const spans = options.includeDeclaration
          ? [binding.definition, ...binding.references]
          : binding.references;
        return spans.map((span) => new Location(doc.uri, range(doc, span)));
      },
    }),
    languages.registerDocumentHighlightProvider(selector, {
      provideDocumentHighlights(doc, position) {
        const binding = at(doc, position)?.binding;
        if (!binding) return;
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
      provideHover(doc, position) {
        const match = at(doc, position);
        if (!match) return;
        const line = doc.positionAt(match.binding.definition.start).line + 1;
        return new Hover(
          cardMarkdown(variableCard(match.binding, line)),
          range(doc, match.span),
        );
      },
    }),
  );
  return function definition(doc: TextDocument, position: Position) {
    const match = at(doc, position);
    if (match && match.binding.definition !== match.span)
      return new Location(doc.uri, range(doc, match.binding.definition));
  };
}
