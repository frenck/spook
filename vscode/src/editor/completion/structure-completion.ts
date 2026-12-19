import {
  CompletionItem,
  CompletionItemKind,
  Range,
  SnippetString,
  type TextDocument,
} from "vscode";
import type { DocumentKind } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { structurePosition } from "./structure-position.ts";
import { structureSuggestions } from "./structure.ts";

export async function structureItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
  kind: DocumentKind,
  data: HomeData,
) {
  const position = structurePosition(text, offset, kind);
  if (!position) return;
  const range = new Range(
    doc.positionAt(start + position.start),
    doc.positionAt(start + position.end),
  );
  const catalog = await data.structure().catch(() => undefined);
  return structureSuggestions(catalog, kind, position).map(
    ({ key, snippet, suggest }) => {
      const item = new CompletionItem(
        key,
        position.section === "mode"
          ? CompletionItemKind.EnumMember
          : CompletionItemKind.Property,
      );
      item.range = range;
      // The column includes a possible list marker. VS Code's default indentation
      // adjustment only sees leading whitespace and would misalign sibling keys.
      item.keepWhitespace = true;
      item.insertText = new SnippetString(snippet);
      if (suggest)
        item.command = {
          command: "editor.action.triggerSuggest",
          title: "Suggest values",
        };
      return item;
    },
  );
}
