import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  languages,
  type Uri,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import { triggerOptions } from "../automations/trigger-groups.ts";
import {
  selectorKeyItems,
  selectorValueItems,
} from "../configuration/blueprints/selector-items.ts";
import { cardItems } from "../dashboards/card-completion.ts";
import type { draftRoutes } from "../dashboards/dashboard-navigation.ts";
import { dashboardSuggestions } from "../dashboards/dashboard-suggestions.ts";
import { entityRowItems } from "../dashboards/entity-rows/completion.ts";
import { gestureItems } from "../dashboards/gestures/completion.ts";
import { visibilityItems } from "../dashboards/visibility/completion.ts";
import type { Draft } from "../drafts/draft.ts";
import { scriptFieldValues } from "../scripts/field-values.ts";
import { localInputItems } from "../scripts/local-inputs.ts";
import { scriptSelectorItems } from "../scripts/selector-completion.ts";
import { lineStart } from "../yaml/lines.ts";
import { registerActionHover } from "./action-hover.ts";
import { scriptInputsAt } from "./action-position.ts";
import { durationKeys, durationPosition } from "./duration.ts";
import { durationStart } from "./duration-start.ts";
import { noSuggestions } from "./no-suggestions.ts";
import {
  type ReferencePosition,
  referencePositions,
} from "./reference-position.ts";
import { renderSuggestions, showCard } from "./render-suggestions.ts";
import { type DraftRequest, requestAt } from "./request.ts";
import { type ResolveSource, yamlSelector } from "./source.ts";
import { structureItems } from "./structure-completion.ts";
import { suggestions } from "./suggestions.ts";

type Items = CompletionItem[] | undefined;
type Suggest = (request: DraftRequest) => Items | Promise<Items>;

// The lines above the cursor that are indented less than all below them, going
// by the text alone. The closest one comes first.
function* linesAbove(text: string, offset: number) {
  let line = lineStart(text, offset);
  let indent = text.slice(line, offset).search(/[^ ]|$/);
  while (indent && line > 1) {
    const end = line - 1;
    line = lineStart(text, end);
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

// What a script says about its own inputs.
function scriptFields({ doc, source, offset, range }: DraftRequest): Items {
  const { text, start } = source;
  if (!text.includes("fields") || insideSteps(text, offset)) return;
  const values = selectorValueItems(doc, text, offset, start, "script");
  if (values) return values;
  // The first levels of a field know which options the home has.
  const keys = selectorKeyItems(doc, text, offset, start, "script");
  if (keys?.nested) return keys.items;
  const field = scriptFieldValues(text, offset);
  return field?.items.map(({ label, insert }) => {
    const item = new CompletionItem(label, CompletionItemKind.Value);
    item.range = range(field);
    item.insertText = insert;
    const quote = text[field.start];
    if (quote === "'" || quote === '"') item.filterText = quote + label;
    item.detail = t("Script input");
    return item;
  });
}

// The inputs of a script in the same files, for a call without a connection.
async function localScriptInputs({ doc, source, offset, stale }: DraftRequest) {
  if (source.data || !source.readScript || !source.text.includes("script."))
    return;
  return localInputItems(doc, source, offset, () => !stale()).catch(
    () => undefined,
  );
}

async function scriptInputValues({ doc, source, offset, stale }: DraftRequest) {
  return scriptSelectorItems(doc, source, offset, () => !stale()).catch(
    () => undefined,
  );
}

async function durations({ source, kind, offset, range }: DraftRequest) {
  const { text, data } = source;
  const empty = durationStart(text, offset, kind);
  const duration = empty ?? durationPosition(text, offset, kind);
  if (!duration) return;
  const keys =
    "units" in duration
      ? duration.units
      : await durationKeys(duration, data).catch(() => []);
  if (!keys.length) return;
  return keys.map((key) => {
    const item = new CompletionItem(key, CompletionItemKind.Property);
    item.range = range(duration);
    item.insertText = (empty ? "\n" + empty.indent : "") + key + ": ";
    if (empty) item.keepWhitespace = true;
    item.detail = t("Duration");
    return item;
  });
}

const gestures: Suggest = ({ doc, source, offset }) =>
  gestureItems(doc, source.text, source.start, offset);

const cards: Suggest = ({ doc, source, offset }) =>
  cardItems(doc, source.text, source.start, offset, source.data);

const entityRows: Suggest = ({ doc, source, offset }) =>
  entityRowItems(doc, source.text, source.start, offset);

const visibility: Suggest = ({ doc, source, offset }) =>
  visibilityItems(doc, source.text, source.start, offset, source.data);

type Reference = NonNullable<Awaited<ReturnType<ReferencePosition>>>;

// Without a home, only what the files themselves can tell.
async function offlineSuggestions(span: Reference, quote: string) {
  if (span.kind === "navigation" || span.kind === "theme")
    return dashboardSuggestions(undefined, span, quote);
  if ("triggerIds" in span && span.triggerIds)
    return triggerOptions(span.triggerIds, quote);
  return [];
}

// Everything the walker of the document knows a place for: an action, an
// entity, a field, a value, a view.
function references(positionFor: ReferencePosition): Suggest {
  return async (request) => {
    const { doc, source, kind, offset, stale } = request;
    const { text, data } = source;
    const inputs =
      data && (kind === "script" || kind === "automation")
        ? scriptInputsAt(text, offset)
        : undefined;
    const span = inputs ?? (await positionFor(doc, source, offset));
    if (!span || stale()) return;
    if ("device" in span && span.device && !workspace.isTrusted) return [];

    const quote = text[span.start - 1];
    const found = data
      ? await suggestions(data, span, quote, { text, offset }).catch(
          noSuggestions,
        )
      : await offlineSuggestions(span, quote);
    if (stale()) return;
    const items = renderSuggestions(found, request, span, inputs?.indent);
    // Where an entity ID fits, a mapping with its settings may fit too.
    const settings =
      kind === "dashboard" && span.kind === "entity"
        ? entityRowItems(doc, text, source.start, offset)
        : undefined;
    return settings ? [...settings, ...items] : items;
  };
}

async function structure(request: DraftRequest) {
  const { text, data } = request.source;
  if (!data && (request.kind !== "script" || !text.includes("fields"))) return;
  return structureItems(request);
}

// Who may know what belongs at the cursor, in the order they are asked. The
// first one that knows this place answers, also when it has nothing to offer.
function sourcesFor(
  { source, kind, offset }: DraftRequest,
  reference: Suggest,
): Suggest[] {
  switch (kind) {
    case "dashboard":
      // The closest enclosing gesture goes before card or visibility fields.
      // This is only about the order. The YAML walker still verifies the slot.
      return insideGestureBlock(source.text, offset)
        ? [gestures, reference, cards, entityRows, visibility]
        : [reference, cards, entityRows, visibility, gestures];
    case "script":
      return [
        scriptFields,
        localScriptInputs,
        scriptInputValues,
        durations,
        reference,
        structure,
      ];
    case "automation":
      return [
        localScriptInputs,
        scriptInputValues,
        durations,
        reference,
        structure,
      ];
    case "scene":
      return [durations, reference, structure];
  }
}

export function registerActionCompletion(
  lookup: (uri: Uri) => Draft | undefined,
  resolve: ResolveSource,
  navigation?: ReturnType<typeof draftRoutes>,
) {
  const positionFor = referencePositions(lookup, navigation);
  const reference = references(positionFor);
  const completion = languages.registerCompletionItemProvider(
    yamlSelector,
    {
      async provideCompletionItems(doc, position, token) {
        const found = await requestAt(resolve, doc, position, token);
        if (!found?.source.kind) return;
        const request: DraftRequest = { ...found, kind: found.source.kind };
        for (const suggest of sourcesFor(request, reference)) {
          const items = await suggest(request);
          if (request.stale()) return;
          if (items) return items;
        }
      },
      resolveCompletionItem: showCard,
    },
    " ",
    ".",
    "/",
    "[",
    ",",
    '"',
    "'",
  );
  return Disposable.from(completion, registerActionHover(resolve, positionFor));
}
