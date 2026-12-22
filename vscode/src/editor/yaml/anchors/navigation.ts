import { countText, t } from "../../../i18n.ts";
import {
  Disposable,
  DocumentHighlight,
  DocumentHighlightKind,
  extensions,
  Hover,
  languages,
  Location,
  MarkdownString,
  Range,
  workspace,
  WorkspaceEdit,
  type CancellationToken,
  type Position,
  type TextDocument,
} from "vscode";
import { isAlias, visit } from "yaml";
import type { ConfigurationFile } from "../../configuration/file-providers.ts";
import { cachedAnalysis } from "../../configuration/sections.ts";
import { contentLines, read } from "./content.ts";
import { anchors, renameAnchor, type Anchor } from "./index.ts";

type Span = Anchor["uses"][number];

function range(doc: TextDocument, span: Span) {
  return new Range(doc.positionAt(span.start), doc.positionAt(span.end));
}

// Whether the YAML extension of Red Hat looks at this document.
export function hasYamlExtension(doc: TextDocument) {
  return (
    [
      "yaml",
      "home-assistant",
      "yaml-textmate",
      "yaml-tmlanguage",
      "ansible",
      "azure-pipelines",
      "dockercompose",
      "github-actions-workflow",
      "manifest-yaml",
      "spring-boot-properties-yaml",
    ].includes(doc.languageId) &&
    !!extensions.getExtension("redhat.vscode-yaml")
  );
}

function hasYamlHover(doc: TextDocument) {
  if (!hasYamlExtension(doc)) return false;
  const settings = workspace.getConfiguration("yaml", doc);
  return settings.get("hover", true) && settings.get("hoverAnchor", true);
}

const mostLines = 12;

// The start of what an alias stands for.
function anchorContent(text: string, { name, start }: Anchor) {
  let lines: string[] | undefined;
  visit(read(text), {
    Node(_, node) {
      if (isAlias(node) || node.anchor !== name || !node.range) return;
      if (node.range[0] < start) return;
      lines = contentLines(text, node);
      return visit.BREAK;
    },
  });
  if (!lines?.join("").trim()) return;
  return lines.length > mostLines ? [...lines.slice(0, mostLines), "…"] : lines;
}

export function registerAnchorNavigation(local: ConfigurationFile): Disposable {
  const index = cachedAnalysis((doc) => anchors(doc.getText()));
  async function at(
    doc: TextDocument,
    position: Position,
    token: CancellationToken,
  ) {
    if (doc !== local.doc || !/[&*]/.test(doc.lineAt(position).text)) return;
    const version = doc.version;
    const source = await local.source(doc);
    if (
      token.isCancellationRequested ||
      version !== doc.version ||
      !source?.current()
    )
      return;
    const offset = doc.offsetAt(position);
    // Also accept a cursor on the marker. Only names are edited or highlighted.
    const covers = (span: Span) =>
      span.start - 1 <= offset && offset <= span.end;
    for (const anchor of index(doc)) {
      const span = covers(anchor) ? anchor : anchor.uses.find(covers);
      if (span) return { anchor, span };
    }
  }

  return Disposable.from(
    languages.registerDefinitionProvider(local.selector, {
      async provideDefinition(doc, position, token) {
        const match = await at(doc, position, token);
        if (match && match.anchor !== match.span)
          return new Location(doc.uri, range(doc, match.anchor));
      },
    }),
    languages.registerReferenceProvider(local.selector, {
      async provideReferences(doc, position, options, token) {
        const match = await at(doc, position, token);
        if (!match) return;
        const { anchor } = match;
        const refs = options.includeDeclaration
          ? [anchor, ...anchor.uses]
          : anchor.uses;
        return refs.map((span) => new Location(doc.uri, range(doc, span)));
      },
    }),
    languages.registerDocumentHighlightProvider(local.selector, {
      async provideDocumentHighlights(doc, position, token) {
        const match = await at(doc, position, token);
        if (!match) return;
        const { anchor } = match;
        return [
          new DocumentHighlight(
            range(doc, anchor),
            DocumentHighlightKind.Write,
          ),
          ...anchor.uses.map(
            (use) =>
              new DocumentHighlight(
                range(doc, use),
                DocumentHighlightKind.Read,
              ),
          ),
        ];
      },
    }),
    languages.registerRenameProvider(local.selector, {
      async prepareRename(doc, position, token) {
        const match = await at(doc, position, token);
        if (match)
          return {
            range: range(doc, match.span),
            placeholder: match.anchor.name,
          };
      },
      async provideRenameEdits(doc, position, name, token) {
        const match = await at(doc, position, token);
        if (!match || match.anchor.name === name) return;
        const edits = renameAnchor(doc.getText(), match.anchor, name);
        if (!edits)
          throw new Error(
            t(
              "Choose an unused YAML anchor name with only letters, numbers, underscores or hyphens.",
            ),
          );
        const edit = new WorkspaceEdit();
        for (const span of edits) edit.replace(doc.uri, range(doc, span), name);
        return edit;
      },
    }),
    languages.registerHoverProvider(local.selector, {
      async provideHover(doc, position, token) {
        if (hasYamlHover(doc)) return;
        const match = await at(doc, position, token);
        if (!match) return;
        const { anchor, span } = match;
        const line = doc.positionAt(anchor.start).line + 1;
        const count = anchor.uses.length;
        const body = new MarkdownString(
          "$(symbol-reference) **YAML anchor**  ·  ",
          true,
        );
        body.appendText(anchor.name);
        body.appendMarkdown(
          `\n\n${countText(count, "Defined on line {1} · {0} alias", "Defined on line {1} · {0} aliases", line)}`,
        );
        const lines = anchorContent(doc.getText(), anchor);
        if (lines) body.appendCodeblock(lines.join("\n"), "yaml");
        return new Hover(
          body,
          range(doc, { start: span.start - 1, end: span.end }),
        );
      },
    }),
  );
}
