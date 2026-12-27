import { displayName } from "../../../connection/home.ts";
import { t } from "../../../i18n.ts";
import { domainName } from "../../home/domain-names.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { statesOf } from "../../target-insertion/entity-first/states.ts";
import { fold } from "../../target-insertion/target-blocks.ts";
import type { TemplateChoice } from "./named.ts";

type Group = {
  domain: string;
  deviceClass?: string;
  title: string;
  entities: Entity[];
};

const domains = [
  ...["light", "switch", "cover", "lock", "climate", "fan", "media_player"],
  ...["person", "vacuum", "valve", "automation", "update"],
];
// Binary sensors people know by what they watch.
const watched = ["window", "door", "garage_door", "motion"];

const fillers = new Set([
  ...["any", "all", "count", "how", "many", "number", "of", "are", "is"],
  ...["the", "in", "that"],
]);

// What a window or a motion sensor says, when Home Assistant has no
// translation at hand.
const watchedStates: Record<string, string> = {
  on: "on open detected",
  off: "off closed clear",
};

function plural(word: string) {
  return /[sxz]$|[cs]h$/.test(word) ? word + "es" : word + "s";
}

async function groups(data: HomeData): Promise<Group[]> {
  const [states, titles] = await Promise.all([
    data.entities(),
    data.domainTitles?.().catch(() => undefined),
  ]);
  const all: Group[] = [
    ...domains.map((domain) => ({
      domain,
      title: domainName(domain, titles),
      entities: states.filter(({ id }) => id.startsWith(domain + ".")),
    })),
    ...watched.map((deviceClass) => ({
      domain: "binary_sensor",
      deviceClass,
      title: domainName(deviceClass),
      entities: states.filter(
        (state) =>
          state.id.startsWith("binary_sensor.") &&
          state.deviceClass === deviceClass,
      ),
    })),
  ];
  return all.filter(({ entities }) => entities.length);
}

// The words that are left after the name of a group: "lights" of "lights on".
// A single light is about one lamp, so ask for the plural, or for "any".
function afterGroup(
  { domain, deviceClass, title }: Group,
  words: string[],
  counting: boolean,
) {
  const names = [fold(title), (deviceClass ?? domain).replaceAll("_", " ")];
  for (const name of names)
    for (const said of [plural(name), name]) {
      const parts = said.split(" ");
      // Titles are often plural already: "Lampen", "Lights".
      const singular = said === name && (names.indexOf(name) || deviceClass);
      if (singular && !counting) continue;
      const at = words.findIndex((_, index) =>
        parts.every((part, offset) => words[index + offset] === part),
      );
      if (at >= 0)
        return words.filter(
          (_, index) => index < at || index >= at + parts.length,
        );
    }
}

const areaLimit = 4;

type Area = { id?: string; name?: string; others: string[] };

async function areas(data: HomeData, words: string[]): Promise<Area[]> {
  const registry = await data.targets().catch(() => undefined);
  const found: Area[] = [{ others: words }];
  if (!words.length || !registry) return found;
  for (const area of registry.list("area")) {
    const name = displayName(area.name, area.id) || area.id;
    const own = fold(name).split(/\s+/);
    const others = words.filter(
      (word) => !own.some((part) => part.startsWith(word)),
    );
    if (others.length < words.length) found.push({ id: area.id, name, others });
  }
  // The area that explains most of the words goes first.
  const [everywhere, ...inside] = found;
  inside.sort((a, b) => a.others.length - b.others.length);
  return [everywhere, ...inside.slice(0, areaLimit)];
}

// "lights on", "windows open", "living room lights on": how many there are, and
// which ones.
export async function countChoices(
  data: HomeData,
  query: string,
  quote: string,
): Promise<TemplateChoice[]> {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const said = words.filter((word) => !fillers.has(word));
  // Halfway "in the". VS Code stops asking once a list is empty.
  if (/^(?:i|t|th)$/.test(said.at(-1) ?? "")) said.pop();
  if (!said.length || /[<>\d]/.test(query)) return [];

  const counting = words.some((word) =>
    ["any", "count", "many"].includes(word),
  );
  const text = (value: string) => quote + value + quote;
  const result: TemplateChoice[] = [];
  let labels: Awaited<ReturnType<HomeData["stateLabels"]>> | undefined;
  for (const group of await groups(data)) {
    const rest = afterGroup(group, said, counting);
    if (!rest) continue;
    labels ??= await data.stateLabels?.().catch(() => undefined);
    const { domain, deviceClass, title, entities } = group;
    const [sample] = entities;

    for (const { id, name, others } of await areas(data, rest)) {
      const states = statesOf(sample).filter((value) => {
        if (/['"\\\r\n]/.test(value)) return false;
        const own = [value.replaceAll("_", " "), labels?.(sample, value) ?? ""];
        if (deviceClass) own.push(watchedStates[value] ?? "");
        const parts = fold(own.join(" ")).split(/\s+/);
        return others.every((word) =>
          parts.some((part) => part.startsWith(word)),
        );
      });

      for (const value of states.slice(0, 2)) {
        const filters = [`states.${domain}`];
        if (deviceClass)
          filters.push(
            `selectattr(${text("attributes.device_class")}, ${text("eq")}, ${text(deviceClass)})`,
          );
        if (id)
          filters.push(
            `selectattr(${text("entity_id")}, ${text("in")}, area_entities(${text(id)}))`,
          );
        filters.push(
          `selectattr(${text("state")}, ${text("eq")}, ${text(value)})`,
        );
        const matching = filters.join(" | ");
        const count = matching + " | list | count";
        const label = labels?.(sample, value) ?? value.replaceAll("_", " ");
        const about = {
          entity: [domain, deviceClass].filter(Boolean).join(" · "),
          name: [name, title, label].filter(Boolean).join(" · "),
        };
        const number = { ...about, state: t("How many"), code: count };
        const any = {
          ...about,
          state: t("Whether there are any"),
          code: count + " > 0",
        };
        const names = {
          ...about,
          state: t("Their names"),
          code: `${matching} | map(attribute=${text("name")}) | join(${text(", ")})`,
        };
        result.push(
          ...(words.includes("any")
            ? [any, number, names]
            : [number, any, names]),
        );
      }
    }
  }
  return result;
}
