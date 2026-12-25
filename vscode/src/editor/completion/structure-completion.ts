import {
  CompletionItem,
  CompletionItemKind,
  Range,
  SnippetString,
  type TextDocument,
} from "vscode";

import { t } from "../../i18n.ts";
import { selectorHelp } from "../configuration/blueprints/selector-help.ts";
import { selectorCard } from "../configuration/blueprints/selector-items.ts";
import { offersValues } from "../configuration/blueprints/selector-values.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { fieldHelp, fieldKeys, noteHelp } from "../hover/structure-hover.ts";
import { structureCatalog, structureSuggestions } from "./structure.ts";
import { structurePosition } from "./structure-position.ts";

let offlineCatalog: ReturnType<typeof structureCatalog>;

function offlineFields() {
  if (offlineCatalog) return offlineCatalog;
  const selectors = Object.fromEntries(
    selectorHelp()
      .filter((item) => !item.legacy)
      .map(({ name }) => [
        name,
        selectorHelp(name)
          .filter((item) => !item.legacy)
          .map((item) => item.name),
      ]),
  );
  offlineCatalog = structureCatalog({
    actions: {},
    field: fieldKeys,
    selectors,
  });
  return offlineCatalog;
}

export async function structureItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
  kind: DocumentKind,
  data?: HomeData,
) {
  const position = structurePosition(text, offset, kind);
  if (!position) return;
  const range = new Range(
    doc.positionAt(start + position.start),
    doc.positionAt(start + position.end),
  );
  const field = position.section === "field";
  const selector =
    position.section === "selector" || position.section === "settings";
  const live = await data?.structure().catch(() => undefined);
  const catalog = live ?? (field || selector ? offlineFields() : undefined);
  const help = selector ? selectorHelp(position.selector) : [];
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
      if (field) item.detail = fieldHelp(key);
      if (key === "note" && !selector) item.documentation = noteHelp();
      const option = help.find((entry) => entry.name === key);
      if (option) {
        item.detail = option.required
          ? t("Required · {0}", option.description)
          : option.description;
        item.documentation = selectorCard(option, position.selector);
        item.sortText = (option.required ? "0" : "1") + key;
      }
      if (
        suggest ||
        (!position.hasValue &&
          !position.comment &&
          (offersValues(position.selector, key) ||
            (field &&
              ["required", "advanced", "example", "default"].includes(key))))
      )
        item.command = {
          command: "editor.action.triggerSuggest",
          title: t("Suggest values"),
        };
      return item;
    },
  );
}
