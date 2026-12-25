import { displayName } from "../../../connection/home.ts";
import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { actionMetadata } from "../../home/action-catalog.ts";
import { whileTyping } from "../../home/cache.ts";
import { domainName, readableKey } from "../../home/domain-names.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { entityMatch } from "../../targets/entity-filter.ts";
import type { Target } from "../../targets/target-registry.ts";
import { fold } from "../target-blocks.ts";
import { namedEntities, type NamedEntity } from "./named.ts";
import { plainText } from "./rows.ts";
import {
  operationsOf,
  type SpokenChoice,
  spokenChoices,
  type SpokenQuery,
  spokenWords,
  stepSnippet,
} from "./steps.ts";
import { type Setting, settingsFor, withoutValue } from "./values.ts";

const entityLimit = 12;
const choiceLimit = 40;
const placeLimit = 4;

function yamlValues({ values }: Setting) {
  const written: Record<string, string> = {};
  for (const [field, value] of Object.entries(values))
    // Only an option is text from the home. The rest is ready to use.
    written[field] = /^(?:option|source|hvac_mode|preset_mode)$/.test(field)
      ? plainText(value)
      : value;
  return written;
}

function accepts(
  services: unknown,
  action: string,
  state: Entity,
  target?: Target,
) {
  const meta = actionMetadata(services, action);
  return mapping(meta) && entityMatch(meta.target, state, target) === "yes";
}

// "hallway 50%", "thermostat 21": an entity and the value it should get.
async function valueChoices(
  data: HomeData,
  named: NamedEntity[],
  { slot }: SpokenQuery,
): Promise<SpokenChoice[]> {
  const { services } = await data.actions();

  const choices: SpokenChoice[] = [];
  let entities = 0;
  for (const { state, target, others } of named) {
    if (entities === entityLimit || choices.length >= choiceLimit) break;
    const settings = settingsFor(state, others).filter(({ action }) =>
      accepts(services, action, state, target),
    );
    if (!settings.length) continue;
    entities++;
    for (const setting of settings)
      choices.push({
        entity: state.id,
        name: displayName(state.name, state.id) || state.id,
        action: setting.action,
        operation: setting.label,
        snippet: stepSnippet(
          services,
          setting.action,
          slot,
          { field: "entity_id", value: state.id },
          yamlValues(setting),
        ),
      });
  }
  return choices;
}

// What people switch for a whole room at once.
const placeDomains = [
  ...["light", "switch", "cover", "climate", "fan", "media_player"],
  ...["lock", "vacuum", "valve", "humidifier"],
];

function aboutDomain(word: string, names: string[]) {
  return names.some(
    (name) =>
      name.startsWith(word) ||
      // "lights" for a domain that is called "Light"
      (word.startsWith(name) && word.length <= name.length + 2),
  );
}

type Place = {
  id: string;
  name: string;
  field: string;
  value: string;
  members: { state: Entity; target?: Target }[];
  others: string[];
};

async function places(data: HomeData, words: string[]): Promise<Place[]> {
  const [states, registry] = await Promise.all([
    data.entities(whileTyping),
    data.targets().catch(() => undefined),
  ]);
  const byId = new Map(states.map((state) => [state.id, state]));
  const members = (ids: string[]) =>
    ids.flatMap((id) => {
      const state = byId.get(id);
      const target = registry?.lookup("entity", id);
      return state && !target?.disabled ? [{ state, target }] : [];
    });

  const found: Place[] = [];
  if (words[0] === "all")
    found.push({
      id: "all",
      name: t("All"),
      field: "entity_id",
      value: "all",
      members: members([...byId.keys()]),
      others: words.slice(1),
    });
  for (const kind of ["area", "floor"] as const)
    for (const place of registry?.list(kind) ?? []) {
      const name = displayName(place.name, place.id) || place.id;
      const own = fold(name + " " + place.id.replaceAll("_", " "));
      const others = words.filter(
        (word) => !own.split(/\s+/).some((part) => part.startsWith(word)),
      );
      if (others.length === words.length) continue;
      found.push({
        id: place.id,
        name,
        field: kind + "_id",
        value: plainText(place.id),
        members: members(registry?.members(kind, place.id) ?? []),
        others,
      });
    }
  // The place that explains most of the words goes first.
  return found.sort((a, b) => a.others.length - b.others.length);
}

// "living room lights off": everything of one kind in a room, on a floor or in
// the whole home.
async function placeChoices(
  data: HomeData,
  words: string[],
  { slot }: SpokenQuery,
): Promise<SpokenChoice[]> {
  const [{ services }, found, titles] = await Promise.all([
    data.actions(),
    places(data, words),
    data.domainTitles().catch(() => undefined),
  ]);

  const choices: SpokenChoice[] = [];
  let shown = 0;
  for (const { id, name, field, value, members, others } of found) {
    if (shown === placeLimit || choices.length >= choiceLimit) break;
    const before = choices.length;
    for (const domain of placeDomains) {
      const own = members.filter(({ state }) =>
        state.id.startsWith(domain + "."),
      );
      if (!own.length) continue;
      const title = domainName(domain, titles);
      const names = fold(title + " " + domain.replaceAll("_", " ")).split(" ");
      const rest = others.filter((word) => !aboutDomain(word, names));
      // Everything in the whole home is a lot. Ask for the kind.
      if (id === "all" && rest.length === others.length) continue;

      const add = (action: string, operation: string, setting?: Setting) =>
        choices.push({
          entity: id,
          name: name + " · " + title,
          action,
          operation,
          snippet: stepSnippet(
            services,
            action,
            slot,
            { field, value },
            setting && yamlValues(setting),
          ),
        });
      const possible = (action: string) =>
        own.some(({ state, target }) =>
          accepts(services, action, state, target),
        );

      const operations = operationsOf(services, domain).filter(
        ({ id, search }) =>
          rest.every((word) =>
            search.split(" ").some((part) => part.startsWith(word)),
          ) && possible(id),
      );
      for (const operation of operations.slice(0, 2))
        add(operation.id, operation.name);

      // The first one that can do it speaks for the others.
      for (const { state, target } of own) {
        const settings = settingsFor(state, rest).filter(({ action }) =>
          accepts(services, action, state, target),
        );
        for (const setting of settings)
          add(setting.action, setting.label, setting);
        if (settings.length) break;
      }
    }
    if (choices.length > before) shown++;
  }
  return choices;
}

const running = new Set(["run", "start", "call", "script"]);

// A script has an action of its own, which waits for it and takes its inputs.
async function scriptChoices(
  data: HomeData,
  words: string[],
  named: NamedEntity[],
  { slot }: SpokenQuery,
): Promise<SpokenChoice[]> {
  const about = words.filter((word) => !running.has(word));
  if (!about.length) return [];
  const known =
    about.length === words.length ? named : await namedEntities(data, about);
  const scripts = known.filter(
    ({ state, others }) => state.id.startsWith("script.") && !others.length,
  );
  if (!scripts.length) return [];

  // The action keeps the key of the script when its entity gets another ID.
  // Another script can have that ID as its key by now.
  const [{ services }, identities] = await Promise.all([
    data.actions(),
    data.supportsScriptIdentities
      ? data.scripts().catch(() => undefined)
      : undefined,
  ]);
  return scripts.flatMap(({ state: { id, name } }) => {
    const action = data.supportsScriptIdentities ? identities?.action(id) : id;
    if (!action || !actionMetadata(services, action)) return [];
    return [
      {
        entity: id,
        name: displayName(name, id) || id,
        action,
        operation: t("Run"),
        snippet: stepSnippet(services, action, slot),
      },
    ];
  });
}

const telling = new Set(["notify", "send", "message", "tell"]);

// "notify phone". These have no entity to name.
async function notifyChoices(
  data: HomeData,
  words: string[],
  { slot }: SpokenQuery,
): Promise<SpokenChoice[]> {
  if (!telling.has(words[0])) return [];
  const about = words.filter((word) => !telling.has(word) && word !== "to");
  const { services } = await data.actions();
  const actions = mapping(services) ? services.notify : undefined;
  if (!mapping(actions)) return [];

  return Object.entries(actions).flatMap(([key, meta]) => {
    if (!/^[a-z0-9_]+$/.test(key) || !mapping(meta)) return [];
    // One with a target is about an entity, which has a name of its own.
    if (mapping(meta.target)) return [];
    const name = readableKey(key.replace(/^mobile_app_/, ""));
    const search = fold(
      [key.replaceAll("_", " "), displayName(meta.name, "")].join(" "),
    );
    if (!about.every((word) => search.includes(word))) return [];
    const action = "notify." + key;
    return [
      {
        entity: action,
        name,
        action,
        operation: t("Send a message"),
        snippet: stepSnippet(services, action, slot),
      },
    ];
  });
}

// Whether the whole name was typed, and not just a part of it.
function saidWhole(name: string, words: string[]) {
  return fold(name)
    .split(/\s+/)
    .every((part) => words.includes(part));
}

// Every step the words can be about, what was named most precisely first.
export async function stepChoices(
  data: HomeData,
  spoken: SpokenQuery,
): Promise<SpokenChoice[]> {
  const words = spokenWords(spoken.query);
  if (!words) return [];

  const named = await namedEntities(data, words);
  const [scripts, notifications, common, values, rooms] = await Promise.all([
    scriptChoices(data, words, named, spoken),
    notifyChoices(data, words, spoken),
    spokenChoices(data, words, named, spoken),
    valueChoices(data, named, spoken),
    placeChoices(data, words, spoken),
  ]);
  const entities = [...scripts, ...notifications, ...common, ...values];
  const whole = entities.filter(({ name }) => saidWhole(name, words));
  const others = entities.filter((choice) => !whole.includes(choice));
  const asked = rooms.filter(
    ({ entity, name }) =>
      entity === "all" || saidWhole(name.split(" · ")[0], words),
  );
  const guessed = rooms.filter((choice) => !asked.includes(choice));

  const result = [...whole, ...asked, ...others, ...guessed];
  if (result.length) return result;
  const rest = withoutValue(spoken.query);
  return rest ? stepChoices(data, { ...spoken, query: rest }) : [];
}
