import {
  DocumentSymbol,
  languages,
  Range,
  SymbolKind,
  type TextDocument,
  type Uri,
} from "vscode";
import { configurationOutline } from "./configuration-outline.ts";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import type { Draft } from "../drafts/draft.ts";
import { outline } from "./outline.ts";
import type { OutlineItem } from "./outline-item.ts";

const symbols = {
  group: SymbolKind.Namespace,
  view: SymbolKind.Module,
  section: SymbolKind.Namespace,
  card: SymbolKind.Object,
  badge: SymbolKind.Constant,
  entity: SymbolKind.Property,
  step: SymbolKind.Function,
  trigger: SymbolKind.Event,
  condition: SymbolKind.Boolean,
} satisfies Record<OutlineItem["kind"], SymbolKind>;

function documentSymbols(
  doc: TextDocument,
  items: OutlineItem[],
): DocumentSymbol[] {
  return items.map((item) => {
    const symbol = new DocumentSymbol(
      item.name,
      item.detail ?? "",
      symbols[item.kind],
      new Range(doc.positionAt(item.start), doc.positionAt(item.end)),
      new Range(
        doc.positionAt(item.selectionStart),
        doc.positionAt(item.selectionEnd),
      ),
    );
    symbol.children = documentSymbols(doc, item.children);
    return symbol;
  });
}

export function registerOutline(lookup: (uri: Uri) => Draft | undefined) {
  return languages.registerDocumentSymbolProvider(
    { scheme: "spook" },
    {
      provideDocumentSymbols(doc, token) {
        const draft = lookup(doc.uri);
        if (!draft || token.isCancellationRequested) return;
        return documentSymbols(doc, outline(doc.getText(), draft.kind));
      },
    },
    { label: "Spook" },
  );
}

export function registerConfigurationOutline(local: ConfigurationFile) {
  return languages.registerDocumentSymbolProvider(
    local.selector,
    {
      async provideDocumentSymbols(doc, token) {
        const source = await local.source(doc);
        if (!source || token.isCancellationRequested) return;
        return documentSymbols(
          doc,
          configurationOutline(doc.getText(), source.data.domain(source.path)),
        );
      },
    },
    { label: "Spook" },
  );
}
