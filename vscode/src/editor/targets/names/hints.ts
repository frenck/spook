import { fold } from "../../target-insertion/target-blocks.ts";
import type { TargetReference } from "../target-references.ts";
import type { Target, TargetKind } from "../target-registry.ts";

export type NameHint = { end: number; name: string };

type Registry = {
  lookup(kind: TargetKind, id: string): Pick<Target, "name"> | undefined;
};

const longest = 40;

// "light.kitchen_ceiling" says enough for "Kitchen ceiling".
function saysName(id: string, name: string) {
  const words = fold(name).match(/[\p{L}\p{N}]+/gu) ?? [];
  const known = fold(id);
  return words.every((word) => known.includes(word));
}

// The names of what these references are about, where the ID does not tell.
export function nameHints(
  text: string,
  references: TargetReference[],
  registry: Registry,
): NameHint[] {
  const result: NameHint[] = [];
  for (const { kind, id, end } of references) {
    const name = registry.lookup(kind, id)?.name;
    if (!name || saysName(id, name)) continue;
    const quoted = /["']/.test(text[end] ?? "");
    result.push({
      end: quoted ? end + 1 : end,
      name:
        name.length > longest
          ? name.slice(0, longest - 1).trimEnd() + "…"
          : name,
    });
  }
  return result;
}
