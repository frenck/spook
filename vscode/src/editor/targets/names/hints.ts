import { fold } from "../../target-insertion/target-blocks.ts";
import { countWords, type ReachedEntities } from "../reach/words.ts";
import type { TargetReference } from "../target-references.ts";
import type { Target, TargetKind } from "../target-registry.ts";

type NameHint = {
  end: number;
  label: string;
  reached?: ReachedEntities;
};

type Registry = {
  lookup(kind: TargetKind, id: string): Pick<Target, "name"> | undefined;
  placeOfNamesake(kind: TargetKind, id: string): string | undefined;
};

const longest = 40;

// "light.kitchen_ceiling" says enough for "Kitchen ceiling".
function saysName(id: string, name: string) {
  const words = fold(name).match(/[\p{L}\p{N}]+/gu) ?? [];
  const known = fold(id);
  return words.every((word) => known.includes(word));
}

function shortName(name: string) {
  return name.length > longest
    ? name.slice(0, longest - 1).trimEnd() + "…"
    : name;
}

// The names of what these references are about, where the ID does not tell, and
// how many entities the step gets to there. With ten lights called "Ceiling",
// the name says little without the room it is in.
export function nameHints(
  text: string,
  references: TargetReference[],
  registry: Registry,
  count?: (reference: TargetReference) => ReachedEntities | undefined,
): NameHint[] {
  const result: NameHint[] = [];
  for (const reference of references) {
    const { kind, id, end } = reference;
    const name = registry.lookup(kind, id)?.name;
    const place = registry.placeOfNamesake(kind, id);
    const reached = count?.(reference);
    const label = [
      name && !saysName(id, name) && shortName(name),
      place && !saysName(id + " " + name, place) && shortName(place),
      reached && countWords(reached),
    ]
      .filter(Boolean)
      .join(" · ");
    if (!label) continue;
    const quoted = /["']/.test(text[end] ?? "");
    result.push({ end: quoted ? end + 1 : end, label, reached });
  }
  return result;
}
