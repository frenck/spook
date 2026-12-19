import { directScript } from "../scripts/identities.ts";
import { inputDocumentation } from "../home/documentation.ts";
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
import { referenceCard } from "../hover/hover-card.ts";
import { structureHover } from "../hover/structure-hover.ts";
import { dashboardHover } from "../hover/dashboard-hover.ts";
import { hoverImage, hoverContents } from "../hover/hover-markdown.ts";
import type { Draft } from "../drafts/draft.ts";
import { dashboardCursor } from "../dashboards/dashboard-position.ts";
import { openRoutes } from "../dashboards/dashboard-navigation.ts";
import { triggerOptions } from "../automations/trigger-groups.ts";
import { automationPosition, platformPosition } from "./platform-position.ts";
import { structureItems } from "./structure-completion.ts";
import { registerTemplateHelp } from "../templates/template-help.ts";
import { members, memberCard } from "../templates/members/catalog.ts";
import {
  jinjaPosition,
  templatePosition,
} from "../templates/template-position.ts";
import {
  yamlSelector,
  type ResolveSource,
  type CompletionSource,
} from "./source.ts";
import { suggestions, describe } from "./suggestions.ts";

const kinds = {
  action: CompletionItemKind.Function,
  field: CompletionItemKind.Property,
  entity: CompletionItemKind.Reference,
  option: CompletionItemKind.EnumMember,
};

export function registerActionCompletion(
  lookup: (uri: Uri) => Draft | undefined,
  resolve: ResolveSource,
) {
  function positionFor(
    doc: TextDocument,
    source: CompletionSource,
    offset: number,
  ) {
    const { text, kind, data } = source;
    if (!data)
      return kind === "automation" ? platformPosition(text, offset) : undefined;
    const span =
      kind === "dashboard"
        ? dashboardCursor(text, offset)
        : kind
          ? automationPosition(text, offset)
          : undefined;
    if (span?.kind === "navigation") {
      const draft = lookup(doc.uri);
      return { ...span, routes: draft ? openRoutes(draft.home, lookup) : [] };
    }
    return span ?? templatePosition(text, offset, data.functions);
  }

  const completion = languages.registerCompletionItemProvider(
    yamlSelector,
    {
      async provideCompletionItems(doc, position, token) {
        const cursor = doc.offsetAt(position);
        const source = await resolve(doc, cursor);
        if (!source) return;
        const { text, data, kind, start } = source;
        const stale = () => token.isCancellationRequested || !source.current();
        if (stale()) return;
        const offset = cursor - start;
        const span = await positionFor(doc, source, offset);
        if (stale()) return;
        if (!span) {
          if (!kind || !data) return;
          const items = await structureItems(
            doc,
            text,
            start,
            offset,
            kind,
            data,
          );
          return stale() ? undefined : items;
        }
        const quote = text[span.start - 1];
        const items = data
          ? await suggestions(data, span, quote, { text, offset }).catch(
              () => [],
            )
          : "triggerIds" in span && span.triggerIds
            ? triggerOptions(span.triggerIds, quote)
            : [];
        if (stale()) return;
        const range = new Range(
          doc.positionAt(start + span.start),
          doc.positionAt(start + span.end),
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
                  doc.positionAt(start + span.start - 1),
                  doc.positionAt(start + span.end + 1),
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

  const hover = languages.registerHoverProvider(yamlSelector, {
    async provideHover(doc, position, token) {
      const cursor = doc.offsetAt(position);
      const source = await resolve(doc, cursor);
      if (!source) return;
      const { data, start } = source;
      const stale = () => token.isCancellationRequested || !source.current();
      if (stale()) return;
      const { kind, text } = source;
      const offset = cursor - start;
      if (/\.\s*\w*$/.test(text.slice(Math.max(0, offset - 100), offset))) {
        const expression = jinjaPosition(text, offset);
        if (expression?.path) {
          const { path, start: from, end } = expression;
          const name = text.slice(from, end);
          if (!name) return;
          const choices = await members(source, from, path).catch(() => []);
          const member = choices.find((option) => option.name === name);
          if (!member || stale()) return;
          const card = memberCard(path, member);
          const image =
            data && card.icon
              ? await hoverImage(data, card, card.id ?? name)
              : undefined;
          if (stale()) return;
          return new Hover(
            hoverContents(card, image),
            new Range(
              doc.positionAt(start + from),
              doc.positionAt(start + end),
            ),
          );
        }
      }
      const key =
        kind === "dashboard"
          ? dashboardHover(text, offset)
          : kind && structureHover(text, offset, kind);
      if (key)
        return new Hover(
          hoverContents(key.card),
          new Range(
            doc.positionAt(start + key.start),
            doc.positionAt(start + key.end),
          ),
        );
      if (!data) return;
      const span = await positionFor(doc, source, offset);
      if (!span || stale()) return;
      const range =
        span.kind === "navigation" || span.kind === "theme"
          ? new Range(
              doc.positionAt(start + span.start),
              doc.positionAt(start + span.end),
            )
          : doc.getWordRangeAtPosition(
              position,
              /[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)?/u,
            );
      if (!range) return;
      const id = doc.getText(range);
      const entry = await describe(data, span, id, {
        text,
        offset: span.start,
      }).catch(() => undefined);
      if (!entry || stale()) return;
      const card = referenceCard(
        span.kind === "platform"
          ? span.scope
          : span.kind === "registry"
            ? span.target
            : span.kind,
        id,
        entry,
      );
      const input = card.kind === "field" || card.kind === "option";
      const field = !input
        ? undefined
        : span.kind === "field"
          ? id
          : span.kind === "option"
            ? span.field
            : undefined;
      const action =
        span.kind === "action"
          ? id
          : input && "action" in span
            ? span.action
            : undefined;
      const platform =
        "platform" in span &&
        (input || span.kind === "platform") &&
        span.section !== "target"
          ? span
          : undefined;
      const [image, page] = await Promise.all([
        hoverImage(data, card, id),
        action
          ? data.actionDocs(action).catch(() => undefined)
          : platform
            ? data
                .platformDocs(
                  platform.scope,
                  platform.kind === "platform" ? id : platform.platform,
                )
                .catch(() => undefined)
            : undefined,
      ]);
      const script =
        action && (directScript(action) || action === "script.turn_on");
      const docs = script
        ? field
          ? "/integrations/script/#passing-values-to-a-script-in-yaml"
          : "/integrations/script/#waiting-for-a-script-to-finish-in-yaml"
        : inputDocumentation(page, field);
      if (stale()) return;
      return new Hover(
        hoverContents(docs ? { ...card, docs } : card, image),
        range,
      );
    },
  });
  return Disposable.from(completion, hover, registerTemplateHelp(resolve));
}
