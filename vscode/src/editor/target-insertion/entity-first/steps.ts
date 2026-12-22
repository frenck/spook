import { compareText } from "../../../i18n.ts";
import { displayName } from "../../../connection/home.ts";
import { mapping } from "../../../protocol/values.ts";
import { actionSnippet } from "../../actions/action-insertion.ts";
import { stepKeys } from "../../automations/step-keys.ts";
import { fieldSuggestions } from "../../completion/action-fields.ts";
import type { CompletionSource } from "../../completion/source.ts";
import { readableKey } from "../../home/domain-names.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { entityMatch } from "../../targets/entity-filter.ts";
import type { Target } from "../../targets/target-registry.ts";
import { fold } from "../target-blocks.ts";
import { targetSlot, type TargetSlot } from "../target-slot.ts";

export type Spoken = { query: string; slot: TargetSlot };

// Other keys that can start a step. Someone typing one is not naming a lamp.
const keys = [...stepKeys, "alias", "enabled", "continue_on_error", "data"];

// Words typed where a new step can start, instead of one of its keys.
export function spokenStep(
  source: CompletionSource,
  offset: number,
): Spoken | undefined {
  const { text, start } = source;
  const cursor = offset - start;
  const line = text.lastIndexOf("\n", cursor - 1) + 1;
  const typed = /^( *(?:- +)*)([^\s#:"'{}[\]&*!|>%@`-][^#:"'{}[\]]*)?$/.exec(
    text.slice(line, cursor),
  );
  if (!typed || !/^[ \t]*(?:\r?\n|$)/.test(text.slice(cursor))) return;

  const [, lead, query = ""] = typed;
  if (!query && !lead.includes("-")) return;
  const at = line + lead.length;
  const empty = { ...source, text: text.slice(0, at) + text.slice(cursor) };
  const slot = targetSlot(empty, start + at);
  if (slot?.kind === "action" && !slot.prefix) return { query, slot };
}

export type SpokenChoice = {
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
const common = ["turn_on", "turn_off", "toggle"];

const searches = new WeakMap<Entity, { target?: Target; text: string }>();

function searchText(state: Entity, target?: Target) {
  const known = searches.get(state);
  if (known && known.target === target) return known.text;
  const text = fold([state.id, state.name, target?.search].join(" "));
  searches.set(state, { target, text });
  return text;
}

type Operation = {
  id: string;
  key: string;
  name: string;
  search: string;
  meta: Record<string, unknown>;
};

function operationsOf(services: unknown, domain: string): Operation[] {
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

// Every word is about the entity or about what to do with it, in any order.
// Words that fit neither rule the entity out.
export async function spokenChoices(
  data: HomeData,
  { query, slot }: Spoken,
): Promise<SpokenChoice[]> {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const [first] = words;
  if (!first || (words.length === 1 && first.length < 2)) return [];
  if (words.length === 1 && keys.some((key) => key.startsWith(first)))
    return [];

  const [{ services }, states, registry] = await Promise.all([
    data.actions(),
    data.entities(),
    data.targets().catch(() => undefined),
  ]);

  const catalog = new Map<string, Operation[]>();
  const found: {
    state: Entity;
    target?: Target;
    rank: number;
    operations: Operation[];
  }[] = [];
  for (const state of states) {
    const target = registry?.lookup("entity", state.id);
    if (target?.disabled) continue;
    const text = searchText(state, target);
    const others = words.filter((word) => !text.includes(word));
    if (others.length === words.length) continue;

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
    const named = (operation: Operation) =>
      words.filter((word) => operation.search.split(" ").includes(word)).length;
    fitting.sort((a, b) => named(b) - named(a));

    // The name someone typed goes before an entity in the same room.
    const name = fold(state.name ?? state.id);
    const about = words.filter((word) => text.includes(word));
    const rank = name.startsWith(about.join(" "))
      ? 0
      : about.every((word) => name.includes(word))
        ? 1
        : 2;
    found.push({
      state,
      target,
      rank,
      operations: fitting,
    });
  }
  found.sort(
    (a, b) =>
      a.rank - b.rank ||
      compareText(a.state.name ?? a.state.id, b.state.name ?? b.state.id),
  );

  const choices: SpokenChoice[] = [];
  let entities = 0;
  for (const { state, target, operations } of found) {
    if (entities === entityLimit || choices.length >= choiceLimit) break;
    const possible = operations
      .filter(({ meta }) => entityMatch(meta.target, state, target) === "yes")
      .slice(0, actionLimit);
    if (!possible.length) continue;
    entities++;
    for (const { id, name, meta } of possible)
      choices.push({
        entity: state.id,
        name: displayName(state.name, state.id) || state.id,
        action: id,
        operation: name,
        snippet: actionSnippet(
          {
            id,
            fields: fieldSuggestions(services, id, []),
            target: "entity_id",
            response:
              mapping(meta.response) && meta.response.optional === false,
          },
          slot,
          state.id,
        ),
      });
  }
  return choices;
}
