import { compareText } from "../../../i18n.ts";
import { displayName } from "../../../connection/home.ts";
import { mapping } from "../../../protocol/values.ts";
import { actionSnippet } from "../../actions/action-insertion.ts";
import {
  conditionKeys,
  stepKeys,
  triggerKeys,
} from "../../automations/step-keys.ts";
import { fieldSuggestions } from "../../completion/action-fields.ts";
import type { CompletionSource } from "../../completion/source.ts";
import { actionMetadata } from "../../home/action-catalog.ts";
import { readableKey } from "../../home/domain-names.ts";
import type { HomeData } from "../../home/home-data.ts";
import { entityMatch } from "../../targets/entity-filter.ts";
import { fold } from "../target-blocks.ts";
import { targetSlot, type TargetSlot } from "../target-slot.ts";
import { namedEntities, type Named } from "./named.ts";

export type Spoken = { query: string; slot: TargetSlot };

// Other keys that can start a step. Someone typing one is not naming a lamp.
const keys = [
  ...stepKeys,
  "alias",
  "note",
  "enabled",
  "continue_on_error",
  "data",
];

// The same for the rows of the other lists.
export const rowKeys: Record<"trigger" | "condition", string[]> = {
  trigger: [
    ...triggerKeys,
    "alias",
    "note",
    "enabled",
    "entity_id",
    "id",
    "to",
    "from",
  ],
  condition: [
    ...conditionKeys,
    "alias",
    "note",
    "enabled",
    "entity_id",
    "state",
  ],
};

// A colon makes a key, except in the middle of a time.
const spokenLine =
  /^( *(?:- +)*)([^\s#:"'{}[\]&*!|>%@`-](?:[^#:"'{}[\]]|(?<=\d):(?=\d|$))*)?$/;

// Whether a line can hold any words at all, before looking any further. A new
// row has none yet, but gets its first suggestions.
export function speaks(line: string) {
  const typed = spokenLine.exec(line);
  return !!typed && (!!typed[2] || /- +$/.test(typed[1]));
}

// Words typed where a new row can start, instead of one of its keys.
export function spokenStep(
  source: CompletionSource,
  offset: number,
): Spoken | undefined {
  const { text, start } = source;
  const cursor = offset - start;
  const line = text.lastIndexOf("\n", cursor - 1) + 1;
  const typed = spokenLine.exec(text.slice(line, cursor));
  if (!typed || !/^[ \t]*(?:\r?\n|$)/.test(text.slice(cursor))) return;

  const [, lead, query = ""] = typed;
  if (!query && !lead.includes("-")) return;
  const at = line + lead.length;
  const empty = { ...source, text: text.slice(0, at) + text.slice(cursor) };
  const slot = targetSlot(empty, start + at);
  if (slot && !slot.prefix) return { query, slot };
}

export type SpokenChoice = {
  // The ID of what it is about: an entity, an area or a floor.
  entity: string;
  name: string;
  action: string;
  operation: string;
  snippet: string;
};

const entityLimit = 12;
const choiceLimit = 40;
// Without a word about the action, a few for each entity say enough.
const actionLimit = 4;
const common = [
  ...["turn_on", "turn_off", "open_cover", "close_cover"],
  ...["open_valve", "close_valve", "toggle"],
];

export type Operation = {
  id: string;
  key: string;
  name: string;
  search: string;
  meta: Record<string, unknown>;
};

export function operationsOf(services: unknown, domain: string): Operation[] {
  const entries = mapping(services) && services[domain];
  if (!mapping(entries)) return [];
  const order = (key: string) => (common.indexOf(key) + 1 || 9) - 1;
  return Object.entries(entries)
    .flatMap(([key, meta]) => {
      if (!/^[a-z0-9_]+$/.test(key) || !mapping(meta)) return [];
      if (!mapping(meta.target)) return [];
      const name = displayName(meta.name, "") || readableKey(key);
      const search = fold(name + " " + key.replaceAll("_", " "));
      return [{ id: domain + "." + key, key, name, search, meta }];
    })
    .sort((a, b) => order(a.key) - order(b.key) || compareText(a.key, b.key));
}

// The rest of a step, once it is known what it does and to what.
export function stepSnippet(
  services: unknown,
  action: string,
  slot: TargetSlot,
  target?: { field: string; value: string },
  values?: Record<string, string>,
) {
  const response = actionMetadata(services, action)?.response;
  return actionSnippet(
    {
      id: action,
      fields: fieldSuggestions(services, action, []),
      target: target?.field,
      response: mapping(response) && response.optional === false,
    },
    slot,
    target?.value,
    values,
  );
}

// "turn off the lights in the living room" says it with fewer words too.
const small = new Set(["the", "in", "my", "of"]);

// Nothing for a single letter, or for the start of a key.
export function spokenWords(query: string) {
  const all = fold(query).split(/\s+/).filter(Boolean);
  const telling = all.filter((word) => !small.has(word));
  const words = telling.length ? telling : all;
  const [first] = words;
  if (!first || (words.length === 1 && first.length < 2)) return;
  if (words.length === 1 && keys.some((key) => key.startsWith(first))) return;
  return words;
}

// Every word is about the entity or about what to do with it, in any order.
// Words that fit neither rule the entity out.
export async function spokenChoices(
  data: HomeData,
  { query, slot }: Spoken,
): Promise<SpokenChoice[]> {
  const words = spokenWords(query);
  if (!words) return [];

  const [{ services }, named] = await Promise.all([
    data.actions(),
    namedEntities(data, words),
  ]);

  const catalog = new Map<string, Operation[]>();
  const found: (Named & { operations: Operation[] })[] = [];
  for (const match of named) {
    const { state, others } = match;
    const domain = state.id.split(".")[0];
    let operations = catalog.get(domain);
    if (!operations) {
      operations = operationsOf(services, domain);
      catalog.set(domain, operations);
    }
    const fitting = operations.filter(({ search }) =>
      others.every((word) => search.includes(word)),
    );
    if (!fitting.length) continue;

    // The "on" of "balcony on" is in the name as well. It still says what to do.
    const spoken = (operation: Operation) =>
      words.filter((word) => operation.search.split(" ").includes(word)).length;
    fitting.sort((a, b) => spoken(b) - spoken(a));

    found.push({ ...match, operations: fitting });
  }

  const choices: SpokenChoice[] = [];
  let entities = 0;
  for (const { state, target, operations } of found) {
    if (entities === entityLimit || choices.length >= choiceLimit) break;
    const possible = operations
      .filter(({ meta }) => entityMatch(meta.target, state, target) === "yes")
      .slice(0, actionLimit);
    if (!possible.length) continue;
    entities++;
    for (const { id, name } of possible)
      choices.push({
        entity: state.id,
        name: displayName(state.name, state.id) || state.id,
        action: id,
        operation: name,
        snippet: stepSnippet(services, id, slot, {
          field: "entity_id",
          value: state.id,
        }),
      });
  }
  return choices;
}
