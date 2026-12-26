import { displayName } from "../../../connection/home.ts";
import { compareText } from "../../../i18n.ts";
import { whileTyping } from "../../home/cache.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { namedEntities } from "../../target-insertion/entity-first/named.ts";
import { measures } from "../../target-insertion/entity-first/states.ts";
import { fold } from "../../target-insertion/target-blocks.ts";
import { cardTypes } from "../card-types.ts";
import type { PartSlot } from "./slot.ts";

type PartChoice = {
  name: string;
  // An entity or area ID.
  id: string;
  // One card, or a tile for each entity of this many.
  type: string;
  count?: number;
  domain?: string;
  text: string;
};

const entityLimit = 12;
const choiceLimit = 40;
const tileLimit = 24;

// What suits an entity, the most likely card first.
const suited: Record<string, string[]> = {
  alarm_control_panel: ["alarm-panel", "tile"],
  calendar: ["calendar", "tile"],
  camera: ["picture-entity", "tile"],
  climate: ["thermostat", "tile"],
  device_tracker: ["tile", "map"],
  humidifier: ["humidifier", "tile"],
  image: ["picture-entity", "tile"],
  light: ["tile", "light", "button"],
  media_player: ["media-control", "tile"],
  person: ["tile", "map"],
  todo: ["todo-list", "tile"],
  water_heater: ["thermostat", "tile"],
  weather: ["weather-forecast", "tile"],
};
const measured = ["tile", "sensor", "gauge", "history-graph"];
const general = ["tile", "button", "entity", "history-graph"];

const lists = new Set(["calendar", "history-graph", "map"]);

function cardsFor(entity: Entity) {
  if (measures(entity)) return measured;
  return suited[entity.id.split(".")[0]] ?? general;
}

function card(type: string, entity: string) {
  if (lists.has(type)) return ["type: " + type, "entities:", "  - " + entity];
  const lines = ["type: " + type, "entity: " + entity];
  if (type === "sensor") lines.push("graph: line");
  if (type === "weather-forecast") lines.push("forecast_type: daily");
  return lines;
}

function rows(parts: string[][], indent: string) {
  return parts
    .map((lines) => "- " + lines.join("\n" + indent + "  "))
    .join("\n" + indent);
}

function title(type: string) {
  return fold(type.replaceAll("-", " ") + " " + cardTypes[type].title);
}

// What people put on a dashboard for a room, in the order they look for it.
const roomDomains = [
  ...["light", "switch", "cover", "climate", "fan"],
  ...["media_player", "lock", "vacuum"],
];

async function roomChoices(
  data: Pick<HomeData, "targets" | "entities">,
  words: string[],
  slot: PartSlot,
): Promise<PartChoice[]> {
  const registry = await data.targets().catch(() => undefined);
  if (!registry?.members) return [];
  const states = new Map(
    (await data.entities(whileTyping)).map((e) => [e.id, e]),
  );

  const result: PartChoice[] = [];
  for (const area of registry.list("area")) {
    const name = displayName(area.name, area.id) || area.id;
    const own = fold(name + " " + area.id.replaceAll("_", " "));
    const others = words.filter((word) => !own.includes(word));
    if (others.length === words.length) continue;

    const shown = (registry.members("area", area.id) ?? []).flatMap((id) => {
      const state = states.get(id);
      const target = registry.lookup("entity", id);
      return state && !target?.disabled && !target?.hidden
        ? [{ id, name: state.name ?? id }]
        : [];
    });
    const groups = roomDomains.flatMap((domain) => {
      const ids = shown
        .filter(({ id }) => id.startsWith(domain + "."))
        .sort((a, b) => compareText(a.name, b.name))
        .map(({ id }) => id);
      return ids.length ? [{ domain, ids }] : [];
    });

    const add = (ids: string[], domain?: string) => {
      const some = ids.slice(0, tileLimit);
      const tiles = some.map((id) => card("tile", id));
      const text =
        slot.kind === "card"
          ? rows(tiles, slot.indent)
          : rows([section(name, tiles)], slot.indent);
      result.push({
        name,
        id: area.id,
        type: "tile",
        count: some.length,
        domain,
        text,
      });
    };

    if (!others.length) {
      if (slot.kind === "card")
        result.push({
          name,
          id: area.id,
          type: "area",
          text: rows([["type: area", "area: " + area.id]], slot.indent),
        });
      if (groups.length > 1) add(groups.flatMap(({ ids }) => ids));
    }
    for (const { domain, ids } of groups) {
      // "living room lights"
      const kind = fold(domain.replaceAll("_", " ") + "s");
      if (
        others.every((word) => kind.split(" ").some((k) => k.startsWith(word)))
      )
        add(ids, domain);
    }
  }
  return result;
}

// A section starts with a heading, like the ones made in Home Assistant.
function section(name: string, tiles: string[][]) {
  const heading = ["type: heading", "heading: " + JSON.stringify(name)];
  const cards = [heading, ...tiles].flatMap((lines) => [
    "  - " + lines[0],
    ...lines.slice(1).map((line) => "    " + line),
  ]);
  return ["type: grid", "cards:", ...cards];
}

// Cards for an entity or a room, from its name. A word can also be about the
// card: "attic gauge".
export async function partChoices(
  data: Pick<HomeData, "targets" | "entities">,
  slot: PartSlot,
): Promise<PartChoice[]> {
  const words = fold(slot.words).split(/\s+/).filter(Boolean);
  if (slot.kind === "view" || !words.length) return [];
  if (
    words.length === 1 &&
    (words[0].length < 2 || "type".startsWith(words[0]))
  )
    return [];

  const rooms = await roomChoices(data, words, slot);
  if (slot.kind === "section") return rooms;

  const result: PartChoice[] = [];
  let entities = 0;
  for (const { state: entity, others } of await namedEntities(data, words)) {
    if (entities === entityLimit || result.length >= choiceLimit) break;
    // Any card can be asked for by its name.
    const types = others.length
      ? [...new Set([...cardsFor(entity), ...measured, ...general])]
      : cardsFor(entity);
    const fitting = types.filter(
      (type) =>
        (type !== "gauge" || measures(entity)) &&
        others.every((word) => title(type).includes(word)),
    );
    if (!fitting.length) continue;
    entities++;
    for (const type of fitting)
      result.push({
        name: displayName(entity.name, entity.id) || entity.id,
        id: entity.id,
        type,
        text: rows([card(type, entity.id)], slot.indent),
      });
  }
  return [...rooms, ...result];
}
