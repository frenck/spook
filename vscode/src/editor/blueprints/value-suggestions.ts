import type { CompletionItem, TextDocument } from "vscode";

import { mapping } from "../../protocol/values.ts";
import { selectorKind, selectorOptions } from "../completion/action-fields.ts";
import { scalarText } from "../configuration/tags.ts";
import type { Entity } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { targetFields } from "../targets/target-position.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import {
  type Candidate,
  needsStates,
  selectorCandidates,
  targetKinds,
} from "./candidates.ts";
import {
  type BlueprintInput,
  selectorConfig,
  selectorType,
} from "./catalog.ts";
import type { TargetField } from "./input-position.ts";
import type { BlueprintPosition, ValuePosition } from "./position.ts";
import {
  type BlueprintSuggestion,
  suggestionItems,
} from "./suggestion-items.ts";

export type Registry = Awaited<ReturnType<HomeData["targets"]>>;

// Home Assistant reads unquoted words like on and 01 as booleans and
// numbers. A select option is a string, so keep it one.
function stringScalar(value: string, quote: string) {
  if (
    !quote &&
    /^(?:y|n|yes|no|true|false|on|off|null|~|[-+.]?\d[\d._:eE+-]*|\.inf|\.nan)$/i.test(
      value,
    )
  )
    return JSON.stringify(value);
  return scalarText(value, quote);
}

export function valueSuggestions(
  position: Exclude<BlueprintPosition, { kind: "path" | "input" }>,
  input: BlueprintInput,
  entities: Entity[],
  registry?: Registry,
): BlueprintSuggestion[] {
  const type = selectorType(input);
  const raw = selectorConfig(input);
  const config = mapping(raw) ? raw : {};

  if (type === "target")
    return targetSuggestions(position, config, entities, registry);
  if (position.kind === "field" || position.field) return [];

  if (type === "boolean")
    return shaped(
      position,
      "single",
      ["true", "false"].map((value) => ({
        value,
        kind: "value",
        detail: input.name,
        // Quoted, true is a string. Leave quoted booleans alone.
        insert: (quote) => (quote ? undefined : value),
      })),
    );

  if (type === "select") {
    // The options of a multiple select are those of a single one, each
    // an item of the list.
    const multiple = config.multiple === true;
    const options = selectorOptions({
      select: { ...config, multiple: false },
    }).filter((option) => !option.type);
    return shaped(
      position,
      multiple ? "many" : "single",
      options.map((option, index) => ({
        value: option.value,
        label: option.label,
        kind: "value",
        detail: option.label ? option.value : undefined,
        sortText: String(index).padStart(4, "0"),
        insert: (quote) => stringScalar(option.value, quote),
      })),
    );
  }

  const kind = selectorKind(input.selector);
  if (!kind || (raw !== null && !mapping(raw))) return [];
  return shaped(
    position,
    config.multiple === true ? "many" : "single",
    selectorCandidates(registry, entities, config, kind).map(entityChoice),
  );
}

type Choice = {
  value: string;
  label?: string;
  kind: BlueprintSuggestion["kind"];
  detail?: string;
  sortText?: string;
  search?: string;
  // The scalar as written with this quote, or nothing when it cannot be.
  insert: (quote: string) => string | undefined;
};

function entityChoice(candidate: Candidate): Choice {
  return {
    value: candidate.id,
    kind: "entity",
    detail:
      candidate.kind === "entity"
        ? candidate.name
        : [candidate.name, candidate.detail].filter(Boolean).join(" · ") ||
          undefined,
    search: candidate.search,
    insert: (quote) => stringScalar(candidate.id, quote),
  };
}

// How many values the YAML at the cursor may hold: one scalar, a list of
// them, or either (a target field takes an ID or a list of IDs).
type Shape = "single" | "many" | "either";

function shaped(
  position: ValuePosition,
  shape: Shape,
  choices: Choice[],
): BlueprintSuggestion[] {
  const scalar = (choice: Choice, quote: string) => {
    const insertText = choice.insert(quote);
    if (insertText === undefined) return [];
    const { label, value, kind, detail, sortText } = choice;
    const filterText = label ? insertText + " " + label : undefined;
    return [
      { label: label ?? value, kind, insertText, detail, sortText, filterText },
    ];
  };

  if (position.list) {
    if (shape === "single") return [];
    return choices
      .filter((choice) => !position.existing.includes(choice.value))
      .flatMap((choice) => scalar(choice, position.quote));
  }
  if (shape !== "many")
    return choices.flatMap((choice) => scalar(choice, position.quote));

  // A list where a plain value was typed: start it on the next line, one
  // level deeper than its key.
  const { block } = position;
  if (!block) return [];
  const prefix = "\n" + " ".repeat(block.indent + 2) + "- ";
  return choices.flatMap((choice) =>
    scalar(choice, "").map((item) => ({
      ...item,
      insertText: prefix + item.insertText,
      start: block.start,
      filterText: choice.search ?? item.filterText ?? choice.value,
    })),
  );
}

function targetSuggestions(
  position: Exclude<BlueprintPosition, { kind: "path" | "input" }>,
  config: Record<string, unknown>,
  entities: Entity[],
  registry?: Registry,
): BlueprintSuggestion[] {
  const field = (id: TargetField, index: number) => ({
    label: id,
    kind: "input" as const,
    insertText: id + ": ",
    sortText: String(index),
  });

  if (position.kind === "field")
    return targetFields.flatMap((id, index) =>
      position.used.has(id) ? [] : [field(id, index)],
    );

  if (!position.field) {
    // A target is a mapping. Typed where a plain value was, it starts on
    // the next line, one level deeper than its key.
    const { block } = position;
    if (position.list || !block) return [];
    const prefix = "\n" + " ".repeat(block.indent + 2);
    return targetFields.map((id, index) => ({
      ...field(id, index),
      insertText: prefix + id + ": ",
      start: block.start,
      filterText: id,
    }));
  }

  const kind = position.field.slice(0, -3) as TargetKind;
  return shaped(
    position,
    "either",
    selectorCandidates(registry, entities, config, undefined, [kind]).map(
      entityChoice,
    ),
  );
}

// Which of the home's data the suggestions at this position need.
export function inventoryKind(
  position: BlueprintPosition,
  input: BlueprintInput,
) {
  if (position.kind !== "value") return;
  if (selectorType(input) === "target")
    return targetKinds.find((kind) => position.field === kind + "_id");
  if (!position.field) return selectorKind(input.selector);
}

// A linked section can supply its input definition offline. Only entity and
// target IDs need the connected home's inventory.
export async function valueCompletions(
  doc: TextDocument,
  { position, input }: { position: BlueprintPosition; input: BlueprintInput },
  data: HomeData | undefined,
  current: () => boolean,
  base = 0,
): Promise<CompletionItem[] | undefined> {
  if (
    (position.kind !== "value" && position.kind !== "field") ||
    position.input !== input.id ||
    input.hidden ||
    !current()
  )
    return;
  let entities: Entity[] = [];
  let registry: Registry;
  const kind = inventoryKind(position, input);
  if (kind) {
    if (!data) return;
    // With only one of the two answers, there are still values to suggest.
    [entities, registry] = await Promise.all([
      needsStates(kind, selectorConfig(input))
        ? data.entities().catch(() => [])
        : [],
      data.targets().catch(() => undefined),
    ]);
    if (!current()) return;
  }
  return suggestionItems(
    doc,
    position,
    valueSuggestions(position, input, entities, registry),
    base,
  );
}
