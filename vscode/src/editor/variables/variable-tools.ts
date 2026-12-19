import {
  CompletionItem,
  CompletionItemKind,
  WorkspaceEdit,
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
import { planVariableRename } from "./variable-rename.ts";
import { responsePosition } from "./response-variable.ts";
import type { Draft } from "../drafts/draft.ts";
import { cardMarkdown } from "../completion/hover-markdown.ts";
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
        const edit = new WorkspaceEdit();
        for (const change of planVariableRename(
          doc.getText(),
          kind,
          doc.offsetAt(position),
          newName,
        )) {
          edit.replace(doc.uri, range(doc, change), change.text);
        }
        return edit;
      },
    }),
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
