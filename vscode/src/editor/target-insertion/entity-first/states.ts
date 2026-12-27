import { displayName } from "../../../connection/home.ts";
import { type Entity, stateChoices } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { clockTime } from "../../yaml/line-end/values.ts";
import { fold } from "../target-blocks.ts";
import { namedEntities } from "./named.ts";

// A state, with its translation.
type OneState = { numeric?: false; value: string; label?: string };
// An open range has no number yet.
export type Limits = { above?: string; below?: string };

export type SpokenState = {
  entity: string;
  name: string;
  // How long, written the way Home Assistant reads it.
  duration?: string;
} & (OneState | ({ numeric: true } & Limits));

const entityLimit = 12;
const stateLimit = 3;
const choiceLimit = 40;

// Home Assistant does not list these with the entity.
const domainStates: Record<string, string[]> = {
  alarm_control_panel: ["armed_away", "armed_home", "disarmed", "triggered"],
  cover: ["open", "closed"],
  device_tracker: ["home", "not_home"],
  lock: ["locked", "unlocked"],
  media_player: ["playing", "paused", "idle", "off"],
  person: ["home", "not_home"],
  sun: ["above_horizon", "below_horizon"],
  timer: ["active", "paused", "idle"],
  vacuum: ["cleaning", "docked", "error"],
  valve: ["open", "closed"],
};

// These say that something changes, not what it is or what it becomes.
const fillers = new Set(["when", "is", "turns", "becomes", "goes"]);

// Many languages write 20,5. With three digits it can also mean thousands, and
// a wrong limit is worse than no suggestion.
const number = String.raw`-?\d+(?:\.\d+|,\d{1,2})?`;
const unit = String.raw`(?:[^\s\d.,]\S{0,4})?`;
const comparison = new RegExp(
  String.raw`^(.*\S)\s+(?:(above|over|>)|(below|under|<))\s*(${number})?\s*${unit}$`,
);
const between = new RegExp(
  String.raw`^(.*\S)\s+between\s+(${number})\s*${unit}\s+and\s+(${number})\s*${unit}$`,
);

const unfinished =
  /(?<=\S)\s+(?:f|fo|for|for\s+\d+|\d+|between(?:\s+-?[\d.,]+(?:\s+and)?)?)\s*$/i;

const decimal = (value: string) => value.replace(",", ".");

type Parts = Limits & {
  duration?: string;
  text: string;
  compares?: boolean;
};

// A name with its state, and the limits or the time that came with it.
export function parts(query: string): Parts {
  let text = fold(query).trim();

  // "hallway off for 1h 30m": try the longest duration first.
  let duration: string | undefined;
  for (const match of text.matchAll(/\s(?:for\s+)?(?=\d)/g)) {
    duration = clockTime(text.slice(match.index + match[0].length));
    if (!duration) continue;
    text = text.slice(0, match.index);
    break;
  }

  const range = between.exec(text);
  if (range)
    return {
      text: range[1],
      above: decimal(range[2]),
      below: decimal(range[3]),
      duration,
    };

  const limit = comparison.exec(text);
  if (!limit) return { text, duration };
  const [, about, above, , value] = limit;
  const found = { text: about, duration, compares: true };
  if (!value) return found;
  return { ...found, [above ? "above" : "below"]: decimal(value) };
}

export function measures(entity: Entity) {
  return (
    !!entity.unit ||
    (/^(?:sensor|number|input_number|counter)\./.test(entity.id) &&
      !!entity.state.trim() &&
      Number.isFinite(Number(entity.state)))
  );
}

export function statesOf(entity: Entity) {
  const known = domainStates[entity.id.split(".")[0]] ?? [];
  return [...new Set([...known, ...stateChoices(entity)])].filter(
    (state) => state !== "unavailable" && state !== "unknown",
  );
}

// An entity and the state it should have, from words in any order. Without a
// word about the state, offer the ones it can have.
export async function spokenStates(
  data: HomeData,
  query: string,
): Promise<SpokenState[]> {
  const { text, above, below, duration, compares } = parts(query);
  const words = text.split(/\s+/).filter((word) => word && !fillers.has(word));
  if (!words.length || (words.length === 1 && words[0].length < 2)) return [];

  const numeric = above !== undefined || below !== undefined || !!compares;
  const [named, labels] = await Promise.all([
    namedEntities(data, words),
    data.stateLabels?.().catch(() => undefined),
  ]);

  const result: SpokenState[] = [];
  let entities = 0;
  for (const { state: entity, others } of named) {
    if (entities === entityLimit || result.length >= choiceLimit) break;
    const base = {
      entity: entity.id,
      name: displayName(entity.name, entity.id) || entity.id,
      duration,
    };

    if (numeric || measures(entity)) {
      if (others.length || !measures(entity)) continue;
      entities++;
      result.push({ ...base, numeric: true, above, below });
      continue;
    }

    const choices = statesOf(entity).flatMap((value) => {
      const label = labels?.(entity, value);
      const own = fold(value.replaceAll("_", " ") + " " + (label ?? ""));
      const said = own.split(/\s+/);
      if (!others.every((word) => said.some((part) => part.startsWith(word))))
        return [];
      // The "on" of "motion on" is in the name as well. It is still a state.
      const rank = words.filter((word) => said.includes(word)).length;
      return [{ value, label, rank }];
    });
    if (!choices.length) continue;
    entities++;
    choices.sort((a, b) => b.rank - a.rank);
    for (const { value, label } of choices.slice(0, stateLimit))
      result.push({ ...base, value, label });
  }
  if (result.length) return result;

  // Halfway "for 5m" or "between 18 and 21" nothing matches. Without suggestions VS Code would stop
  // asking, so keep offering what comes before it.
  const tail = unfinished.exec(query);
  return tail ? spokenStates(data, query.slice(0, tail.index)) : [];
}
