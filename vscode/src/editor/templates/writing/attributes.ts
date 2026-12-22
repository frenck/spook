import { displayName } from "../../../connection/home.ts";
import { t } from "../../../i18n.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { namedEntities } from "../../target-insertion/entity-first/named.ts";
import { parts } from "../../target-insertion/entity-first/states.ts";
import type { TemplateChoice } from "./named.ts";

type Home = Pick<HomeData, "entities" | "targets">;

const entityLimit = 6;
const attributeLimit = 3;

function named({ id, name }: Entity) {
  return { entity: id, name: displayName(name, id) || id };
}

function split(text: string) {
  return text.split(/\s+/).filter(Boolean);
}

// "hallway brightness above 50": what an entity knows besides its state.
export async function attributeChoices(
  data: Home,
  query: string,
  quote: string,
): Promise<TemplateChoice[]> {
  const { text, above, below, duration } = parts(query);
  const words = split(text);
  if (duration || words.length < 2) return [];

  const result: TemplateChoice[] = [];
  let entities = 0;
  for (const { state, others } of await namedEntities(data, words)) {
    if (entities === entityLimit) break;
    if (!others.length) continue;
    const limited = above !== undefined || below !== undefined;
    const known = limited ? state.numericAttributeNames : state.attributeNames;
    const fitting = (known ?? []).filter((attribute) => {
      const said = attribute.toLowerCase().split(/[_.-]/);
      return others.every((word) => said.some((part) => part.startsWith(word)));
    });
    if (!fitting.length) continue;
    entities++;

    for (const attribute of fitting.slice(0, attributeLimit)) {
      const read = `state_attr(${quote}${state.id}${quote}, ${quote}${attribute}${quote})`;
      // A lamp that is off has no brightness. That is less than any other.
      const number = read + " | float(0)";
      const code = !limited
        ? read
        : above !== undefined && below !== undefined
          ? `${above} < ${number} < ${below}`
          : above !== undefined
            ? `${number} > ${above}`
            : `${number} < ${below}`;
      result.push({
        ...named(state),
        state: attribute.replaceAll("_", " "),
        code,
      });
    }
  }
  return result;
}

// states.light.hallway, or with brackets when the name starts with a digit.
function stateObject(id: string, quote: string) {
  const [domain, name] = id.split(".");
  return /^\d/.test(name)
    ? `states.${domain}[${quote}${name}${quote}]`
    : `states.${domain}.${name}`;
}

const asking = new Set(["minutes", "time", "long", "how", "last"]);

// "minutes since hallway motion": how long ago it changed.
export async function changeChoices(
  data: Home,
  query: string,
  quote: string,
): Promise<TemplateChoice[]> {
  const words = split(query.toLowerCase());
  const since = words.findIndex(
    (word, index) =>
      word === "since" ||
      word === "changed" ||
      // Still being typed.
      (index > 0 && index === words.length - 1 && "since".startsWith(word)),
  );
  if (since < 0) return [];
  const about = words.filter(
    (word, index) => index !== since && !asking.has(word) && word !== "changed",
  );
  if (!about.length) return [];

  const found = (await namedEntities(data, about)).filter(
    ({ others }) => !others.length,
  );
  return found.slice(0, entityLimit).flatMap(({ state }) => {
    const changed = stateObject(state.id, quote) + ".last_changed";
    const elapsed = `(now() - ${changed}).total_seconds()`;
    return [
      {
        ...named(state),
        state: t("Minutes since the last change"),
        code: `${elapsed} // 60`,
      },
      {
        ...named(state),
        state: t("Time since the last change, as text"),
        code: `time_since(${changed})`,
      },
    ];
  });
}
