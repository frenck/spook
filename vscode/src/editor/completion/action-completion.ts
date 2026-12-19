import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  Hover,
  languages,
  Range,
  type TextDocument,
  type Uri,
} from "vscode";
import { referenceCard } from "./hover-card.ts";
import { cardImage, cardMarkdown } from "./hover-markdown.ts";
import type { Draft } from "../drafts/draft.ts";
import { dashboardCursor } from "../dashboards/dashboard-position.ts";
import { openRoutes } from "../dashboards/dashboard-navigation.ts";
import { triggerOptions } from "../automations/trigger-groups.ts";
import { automationPosition, platformPosition } from "./platform-position.ts";
import { structureItems } from "./structure-completion.ts";
import { registerTemplateHelp } from "../templates/template-help.ts";
import { templatePosition } from "../templates/template-position.ts";
import type { HomeData } from "../home/home-data.ts";
import { suggestions, describe } from "./suggestions.ts";

const kinds = {
  action: CompletionItemKind.Function,
  field: CompletionItemKind.Property,
  entity: CompletionItemKind.Reference,
  option: CompletionItemKind.EnumMember,
};

export function registerActionCompletion(
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
) {
  function positionFor(doc: TextDocument, offset: number, data: HomeData) {
    const text = doc.getText();
    const draft = lookup(doc.uri);
    const span =
      draft?.kind === "dashboard"
        ? dashboardCursor(text, offset)
        : automationPosition(text, offset);
    if (span?.kind === "navigation")
      return { ...span, routes: draft ? openRoutes(draft.home, lookup) : [] };
    return span ?? templatePosition(text, offset, data.functions);
  }

  const selector = { scheme: "spook" };
  const completion = languages.registerCompletionItemProvider(
    selector,
    {
      async provideCompletionItems(doc, position, token) {
        const data = dataFor(doc);
        if (!data && lookup(doc.uri)?.kind !== "automation") return;
        const text = doc.getText();
        const version = doc.version;
        const stale = () =>
          token.isCancellationRequested ||
          version !== doc.version ||
          dataFor(doc) !== data;
        const offset = doc.offsetAt(position);
        const span = data
          ? await positionFor(doc, offset, data)
          : platformPosition(text, offset);
        if (stale()) return;
        if (!span) {
          const draft = lookup(doc.uri);
          if (!draft || !data) return;
          const items = await structureItems(doc, offset, draft.kind, data);
          return stale() ? undefined : items;
        }
        const quote = text[span.start - 1];
        const items = data
          ? await suggestions(data, span, quote).catch(() => [])
          : "triggerIds" in span && span.triggerIds
            ? triggerOptions(span.triggerIds, quote)
            : [];
        if (stale()) return;
        const range = new Range(
          doc.positionAt(span.start),
          doc.positionAt(span.end),
        );
        return items.map(
          ({
            kind,
            label,
            detail,
            description,
            insertText,
            filterText,
            displayName,
            opensMapping,
            required,
            suggestValues,
            replaceQuotes,
          }) => {
            const title = displayName
              ? { label: displayName, description: label }
              : kind === "entity" && detail
                ? { label, description: detail }
                : label;
            const item = new CompletionItem(title, kinds[kind]);
            item.filterText = filterText;
            item.detail = detail;
            item.documentation = description;
            item.insertText = insertText ?? label;
            item.range = replaceQuotes
              ? new Range(
                  doc.positionAt(span.start - 1),
                  doc.positionAt(span.end + 1),
                )
              : range;
            if (required || ("exclude" in span && label === "entity_id"))
              item.sortText = "!" + label;
            if (
              opensMapping &&
              !text.slice(span.start, span.end).includes(":") &&
              !doc.lineAt(position).text.slice(range.end.character).trim()
            ) {
              item.keepWhitespace = true;
              item.insertText =
                label + ":\n" + " ".repeat(range.start.character + 2);
              suggestValues = true;
            }
            if (suggestValues)
              item.command = {
                command: "editor.action.triggerSuggest",
                title: "Suggest values",
              };
            return item;
          },
        );
      },
    },
    " ",
    ".",
    "/",
    "[",
    ",",
    '"',
    "'",
  );

  const hover = languages.registerHoverProvider(selector, {
    async provideHover(doc, position, token) {
      const data = dataFor(doc);
      if (!data) return;
      const version = doc.version;
      const span = await positionFor(doc, doc.offsetAt(position), data);
      if (
        !span ||
        token.isCancellationRequested ||
        version !== doc.version ||
        dataFor(doc) !== data
      )
        return;
      const range =
        span.kind === "navigation" || span.kind === "theme"
          ? new Range(doc.positionAt(span.start), doc.positionAt(span.end))
          : doc.getWordRangeAtPosition(
              position,
              /[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)?/u,
            );
      if (!range) return;
      const id = doc.getText(range);
      const entry = await describe(data, span, id).catch(() => undefined);
      if (
        !entry ||
        token.isCancellationRequested ||
        dataFor(doc) !== data ||
        doc.version !== version
      )
        return;
      const card = referenceCard(
        span.kind === "platform"
          ? span.scope
          : span.kind === "registry"
            ? span.target
            : span.kind,
        id,
        entry,
      );
      const image = await cardImage(data, card.icon);
      if (
        token.isCancellationRequested ||
        dataFor(doc) !== data ||
        doc.version !== version
      )
        return;
      return new Hover(cardMarkdown(card, image), range);
    },
  });
  return Disposable.from(
    completion,
    hover,
    registerTemplateHelp(dataFor, (doc) => lookup(doc.uri)?.kind),
  );
}
