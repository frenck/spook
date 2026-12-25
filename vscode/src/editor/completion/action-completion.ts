import { parseDocument } from "yaml";
import { t } from "../../i18n.ts";
import { localInputHover } from "../scripts/local-hover.ts";
import { localInputItems } from "../scripts/local-inputs.ts";
import { cardAttributeHover } from "../dashboards/card-options/live.ts";
import { cardItems } from "../dashboards/card-completion.ts";
import { configurationYaml } from "../configuration/sections.ts";
import {
  selectorHover,
  selectorKeyItems,
  selectorValueItems,
} from "../configuration/blueprints/selector-items.ts";
import { scriptSelectorItems } from "../scripts/selector-completion.ts";
import { scriptFieldValues } from "../scripts/field-values.ts";
import { scriptInputsAt } from "./action-position.ts";
import { durationStart } from "./duration-start.ts";
import { durationHover } from "../hover/duration.ts";
import { numberRange } from "../hover/number-range.ts";
import { durationPosition, durationKeys } from "./duration.ts";
import { visibilityItems } from "../dashboards/visibility/completion.ts";
import { entityRowItems } from "../dashboards/entity-rows/completion.ts";
import { gestureItems } from "../dashboards/gestures/completion.ts";
import { directScript } from "../scripts/identities.ts";
import { inputDocumentation } from "../home/documentation.ts";
import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  Hover,
  languages,
  workspace,
  Range,
  type TextDocument,
  type Uri,
} from "vscode";
import { referenceCard } from "../hover/hover-card.ts";
import { structureHover } from "../hover/structure-hover.ts";
import { dashboardHover } from "../hover/dashboard-hover.ts";
import {
  cardMarkdown,
  hoverImage,
  hoverContents,
} from "../hover/hover-markdown.ts";
import type { Draft } from "../drafts/draft.ts";
import { dashboardCursor } from "../dashboards/dashboard-position.ts";
import { dashboardSuggestions } from "../dashboards/dashboard-suggestions.ts";
import type { draftRoutes } from "../dashboards/dashboard-navigation.ts";
import { triggerOptions } from "../automations/trigger-groups.ts";
import { automationPosition, platformPosition } from "./platform-position.ts";
import { fieldOwner } from "./field-owner.ts";
import { structureItems } from "./structure-completion.ts";
import { templateHover } from "../templates/template-hover.ts";
import {
  yamlSelector,
  type ResolveSource,
  type CompletionSource,
} from "./source.ts";
import { completeInputs } from "./required-command.ts";
import { suggestions, describe } from "./suggestions.ts";

// The lines above the cursor that are indented less than all below them, going
// by the text alone. The closest one comes first.
function* linesAbove(text: string, offset: number) {
  let line = text.lastIndexOf("\n", offset - 1) + 1;
  let indent = /^ */.exec(text.slice(line, offset))![0].length;
  while (indent && line > 1) {
    const end = line - 1;
    line = text.lastIndexOf("\n", end - 1) + 1;
    const previous = text.slice(line, end);
    const first = previous.search(/\S/);
    if (first < 0 || first >= indent || previous[first] === "#") continue;
    yield previous;
    indent = first;
  }
}

function insideGestureBlock(text: string, offset: number) {
  const [owner] = linesAbove(text, offset);
  return !!owner && /^ *\w+_action:/.test(owner);
}

// The inputs of a script are not in its steps. Looking for them there reads
// the whole script a few times for nothing.
function insideSteps(text: string, offset: number) {
  const top = [...linesAbove(text, offset)].at(-1);
  return !!top && /^ *sequence:/.test(top);
}

const kinds = {
  action: CompletionItemKind.Function,
  field: CompletionItemKind.Property,
  entity: CompletionItemKind.Reference,
  option: CompletionItemKind.EnumMember,
};

export function registerActionCompletion(
  lookup: (uri: Uri) => Draft | undefined,
  resolve: ResolveSource,
  navigation?: ReturnType<typeof draftRoutes>,
) {
  async function positionFor(
    doc: TextDocument,
    source: CompletionSource,
    offset: number,
    original?: ReturnType<typeof parseDocument>,
  ) {
    const { text, kind, data } = source;
    if (!data && kind !== "dashboard")
      return kind === "automation" ? platformPosition(text, offset) : undefined;
    const span =
      kind === "dashboard"
        ? dashboardCursor(text, offset, original)
        : kind
          ? automationPosition(text, offset, original)
          : undefined;
    if (span?.kind === "theme")
      return { ...span, themes: source.dashboardThemes };
    if (span?.kind === "navigation") {
      if (source.dashboardRoutes)
        return {
          ...span,
          routes: source.dashboardRoutes(),
          overrides: source.dashboardOverrides,
        };
      const draft = lookup(doc.uri);
      if (!draft || !navigation) return;
      const views = await navigation.views(draft.home);
      if (!views) return;
      return { ...span, ...views };
    }
    return span;
  }

  const cards = new WeakMap<
    CompletionItem,
    () => ReturnType<typeof cardMarkdown>
  >();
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
        if (
          kind === "script" &&
          text.includes("fields") &&
          !insideSteps(text, offset)
        ) {
          const values = selectorValueItems(doc, text, offset, start, "script");
          if (values) return values;
          // The first levels of a field know which options the home has.
          const keys = selectorKeyItems(doc, text, offset, start, "script");
          if (keys?.nested) return keys.items;
          const field = scriptFieldValues(text, offset);
          if (field)
            return field.items.map(({ label, insert }) => {
              const item = new CompletionItem(label, CompletionItemKind.Value);
              item.range = new Range(
                doc.positionAt(start + field.start),
                doc.positionAt(start + field.end),
              );
              item.insertText = insert;
              const quote = text[field.start];
              if (quote === "'" || quote === '"')
                item.filterText = quote + label;
              item.detail = t("Script input");
              return item;
            });
        }
        if (kind === "script" || kind === "automation") {
          if (!data && source.readScript && text.includes("script.")) {
            const keys = await localInputItems(
              doc,
              source,
              offset,
              () => !stale(),
            ).catch(() => undefined);
            if (stale()) return;
            if (keys) return keys;
          }
          const items = await scriptSelectorItems(
            doc,
            source,
            offset,
            () => !stale(),
          ).catch(() => undefined);
          if (stale()) return;
          if (items) return items;
        }
        const empty = kind && durationStart(text, offset, kind);
        const duration =
          empty ?? (kind && durationPosition(text, offset, kind));
        if (duration) {
          const keys =
            "units" in duration
              ? duration.units
              : await durationKeys(duration, data).catch(() => []);
          if (stale()) return;
          if (keys.length)
            return keys.map((key) => {
              const item = new CompletionItem(key, CompletionItemKind.Property);
              item.range = new Range(
                doc.positionAt(start + duration.start),
                doc.positionAt(start + duration.end),
              );
              item.insertText = (empty ? "\n" + empty.indent : "") + key + ": ";
              if (empty) item.keepWhitespace = true;
              item.detail = t("Duration");
              return item;
            });
        }
        // Try the closest enclosing gesture before card or visibility fields.
        // This is a dispatch hint only. The YAML walker still verifies the slot.
        const gestureFirst =
          kind === "dashboard" && insideGestureBlock(text, offset);
        if (gestureFirst) {
          const items = gestureItems(doc, text, start, offset);
          if (items) return items;
        }
        const inputs =
          data && (kind === "script" || kind === "automation")
            ? scriptInputsAt(text, offset)
            : undefined;
        const span = inputs ?? (await positionFor(doc, source, offset));
        if (stale()) return;
        if (!span) {
          if (kind === "dashboard") {
            const cards = await cardItems(doc, text, start, offset, data);
            if (stale()) return;
            if (cards) return cards;
            const rows = entityRowItems(doc, text, start, offset);
            if (rows) return rows;
            const items = await visibilityItems(doc, text, start, offset, data);
            if (stale()) return;
            return (
              items ??
              (gestureFirst
                ? undefined
                : gestureItems(doc, text, start, offset))
            );
          }
          if (
            !kind ||
            (!data && (kind !== "script" || !text.includes("fields")))
          )
            return;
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
        if ("device" in span && span.device && !workspace.isTrusted) return;
        const quote = text[span.start - 1];
        const items = data
          ? await suggestions(data, span, quote, { text, offset }).catch(
              () => [],
            )
          : span.kind === "navigation" || span.kind === "theme"
            ? await dashboardSuggestions(undefined, span, quote)
            : "triggerIds" in span && span.triggerIds
              ? triggerOptions(span.triggerIds, quote)
              : [];
        if (stale()) return;
        const range = new Range(
          doc.positionAt(start + span.start),
          doc.positionAt(start + span.end),
        );
        const suggested = items.map(
          ({
            kind,
            label,
            detail,
            description,
            insertText,
            filterText,
            displayName,
            entityPreview,
            opensMapping,
            required,
            suggestValues,
            replaceQuotes,
          }) => {
            const title =
              entityPreview?.label ??
              (displayName
                ? { label: displayName, description: label }
                : kind === "entity" && detail
                  ? { label, description: detail }
                  : label);
            const item = new CompletionItem(title, kinds[kind]);
            item.filterText = filterText;
            if (entityPreview)
              cards.set(item, () => cardMarkdown(entityPreview.card()));
            else {
              item.detail = detail;
              item.documentation = description;
            }
            item.insertText = insertText ?? label;
            item.range = replaceQuotes
              ? new Range(
                  doc.positionAt(start + span.start - 1),
                  doc.positionAt(start + span.end + 1),
                )
              : range;
            if (inputs) {
              item.keepWhitespace = true;
              item.insertText = "\n" + inputs.indent + item.insertText;
            }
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
                title: t("Suggest values"),
              };
            if (kind === "action") item.command = completeInputs();
            return item;
          },
        );
        // Where an entity ID fits, a mapping with its settings may fit too.
        const settings =
          kind === "dashboard" && span.kind === "entity"
            ? entityRowItems(doc, text, start, offset)
            : undefined;
        return settings ? [...settings, ...suggested] : suggested;
      },
      resolveCompletionItem(item) {
        const card = cards.get(item);
        if (card) item.documentation = card();
        return item;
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
      // A dashboard is the whole document, so its tree is there already.
      let original: ReturnType<typeof parseDocument> | undefined =
        kind === "dashboard" && !start && text === doc.getText()
          ? configurationYaml(doc)
          : undefined;
      if (text.includes("{{") || text.includes("{%")) {
        original ??= parseDocument(text, {
          stringKeys: true,
          prettyErrors: false,
          logLevel: "error",
        });
        const expression = await templateHover(source, offset, original).catch(
          () => undefined,
        );
        if (stale()) return;
        if (expression) {
          const { card, start: from, end } = expression;
          const image =
            data && card.icon
              ? await hoverImage(data, card, card.id ?? card.title)
              : undefined;
          if (stale()) return;
          return new Hover(
            hoverContents(card, image, data),
            new Range(
              doc.positionAt(start + from),
              doc.positionAt(start + end),
            ),
          );
        }
      }
      if (kind && kind !== "dashboard") {
        if (!data && source.readScript && text.includes("script.")) {
          const input = await localInputHover(
            doc,
            source,
            offset,
            () => !stale(),
          ).catch(() => undefined);
          if (stale()) return;
          if (input) return input;
        }
        const unit = await durationHover(text, offset, kind, data).catch(
          () => undefined,
        );
        if (stale()) return;
        if (unit)
          return new Hover(
            hoverContents({
              kind: "field",
              title: unit.title,
              description: unit.description,
            }),
            new Range(
              doc.positionAt(start + unit.start),
              doc.positionAt(start + unit.end),
            ),
          );
      }
      if (kind === "script" && text.includes("fields")) {
        const help = selectorHover(doc, text, offset, start, "script");
        if (help) return help;
      }
      const key =
        kind === "dashboard"
          ? (dashboardHover(text, offset, original) ??
            (data && (await cardAttributeHover(data, text, offset))))
          : kind && kind !== "scene" && structureHover(text, offset, kind);
      if (stale()) return;
      if (key)
        return new Hover(
          hoverContents(key.card),
          new Range(
            doc.positionAt(start + key.start),
            doc.positionAt(start + key.end),
          ),
        );
      if (!data && kind !== "dashboard") return;
      const span = await positionFor(doc, source, offset, original);
      if (!span || stale()) return;
      if (span.kind === "navigation" || span.kind === "theme") {
        const path =
          "decoded" in span && typeof span.decoded === "string"
            ? span.decoded
            : text.slice(span.start, span.end);
        const [item] = await dashboardSuggestions(data, span, "", path);
        if (!item?.card || stale()) return;
        return new Hover(
          hoverContents(item.card),
          new Range(
            doc.positionAt(start + span.start),
            doc.positionAt(start + span.end),
          ),
        );
      }
      if (!data) return;
      const scalar =
        span.kind === "option"
          ? numberRange(text, offset, original)
          : undefined;
      const range = scalar
        ? new Range(
            doc.positionAt(start + scalar.start),
            doc.positionAt(start + scalar.end),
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
      const detail =
        span.kind === "field" || span.kind === "option"
          ? fieldOwner(card, span)
          : card;
      return new Hover(
        hoverContents(docs ? { ...detail, docs } : detail, image, data),
        range,
      );
    },
  });
  return Disposable.from(completion, hover);
}
