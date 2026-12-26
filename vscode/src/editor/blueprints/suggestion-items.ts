import {
  CompletionItem,
  CompletionItemKind,
  Range,
  SnippetString,
  type TextDocument,
} from "vscode";

import { t } from "../../i18n.ts";
import { completeInputs } from "../completion/required-command.ts";
import { type BlueprintCard, blueprintMarkdown } from "./cards.ts";
import type { BlueprintPosition } from "./position.ts";

// A suggestion replaces the span of its position, unless it starts earlier:
// a list or mapping written where a plain value was begins after the colon.
export type BlueprintSuggestion = {
  label: string;
  kind: "blueprint" | "folder" | "input" | "value" | "entity";
  insertText: string;
  detail?: string;
  card?: BlueprintCard;
  sortText?: string;
  start?: number;
  filterText?: string;
};

const completionKinds = {
  blueprint: CompletionItemKind.File,
  folder: CompletionItemKind.Folder,
  input: CompletionItemKind.Field,
  value: CompletionItemKind.EnumMember,
  entity: CompletionItemKind.Reference,
};

export function suggestionItems(
  doc: TextDocument,
  position: BlueprintPosition,
  suggestions: BlueprintSuggestion[],
  base: number,
): CompletionItem[] {
  const end = doc.positionAt(base + position.end);
  return suggestions.map((suggestion) => {
    const item = new CompletionItem(
      suggestion.label,
      completionKinds[suggestion.kind],
    );
    const start = suggestion.start ?? position.start;
    item.range = new Range(doc.positionAt(base + start), end);
    item.insertText = suggestion.insertText;
    if (suggestion.kind === "blueprint") item.command = completeInputs();
    if (suggestion.kind === "folder") {
      const path = suggestion.insertText;
      if (path.startsWith("'") || path.startsWith('"'))
        item.insertText = new SnippetString()
          .appendText(path.slice(0, -1))
          .appendTabstop(0)
          .appendText(path.slice(-1));
      item.command = {
        command: "editor.action.triggerSuggest",
        title: t("Browse blueprints"),
      };
    }
    item.filterText = suggestion.filterText ?? suggestion.insertText;
    // A list or mapping on the next lines carries its own indent.
    if (suggestion.insertText.includes("\n")) item.keepWhitespace = true;
    item.detail = suggestion.detail;
    item.sortText = suggestion.sortText;
    if (suggestion.card)
      item.documentation = blueprintMarkdown(suggestion.card);
    return item;
  });
}
