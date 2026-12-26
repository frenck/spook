import { compareText } from "../../../i18n.ts";
import { whileTyping } from "../../home/cache.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import type { Target } from "../../targets/target-registry.ts";
import { fold } from "../target-blocks.ts";

export type NamedEntity = {
  state: Entity;
  target?: Target;
  // The words that are not about the entity, but about what to do with it.
  others: string[];
};

const searches = new WeakMap<Entity, { target?: Target; text: string }>();

function searchText(state: Entity, target?: Target) {
  const known = searches.get(state);
  if (known && known.target === target) return known.text;
  const text = fold([state.id, state.name, target?.search].join(" "));
  searches.set(state, { target, text });
  return text;
}

// The entities that at least one of these words is about, best match first.
export async function namedEntities(
  data: Pick<HomeData, "entities" | "targets">,
  words: string[],
): Promise<NamedEntity[]> {
  const [states, registry] = await Promise.all([
    data.entities(whileTyping),
    data.targets().catch(() => undefined),
  ]);

  const found: (NamedEntity & { rank: number })[] = [];
  for (const state of states) {
    const target = registry?.lookup("entity", state.id);
    if (target?.disabled) continue;
    const text = searchText(state, target);
    const others = words.filter((word) => !text.includes(word));
    if (others.length === words.length) continue;

    // The name that was typed goes before an entity in the same room.
    const name = fold(state.name ?? state.id);
    const about = words.filter((word) => text.includes(word));
    const rank = name.startsWith(about.join(" "))
      ? 0
      : about.every((word) => name.includes(word))
        ? 1
        : 2;
    found.push({ state, target, others, rank });
  }

  return found.sort(
    (a, b) =>
      a.rank - b.rank ||
      compareText(a.state.name ?? a.state.id, b.state.name ?? b.state.id),
  );
}
