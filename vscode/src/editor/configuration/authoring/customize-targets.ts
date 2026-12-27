import type { Entity } from "../../home/entities.ts";

type Target = { id: string; name?: string; entity?: Entity; count: number };

export function customizeTargets(
  entities: Entity[],
  domain: "customize" | "customize_domain",
  existing: Set<string>,
) {
  const targets = new Map<string, Target>();
  const seen = new Set<string>();
  for (const entity of entities) {
    if (seen.has(entity.id)) continue;
    seen.add(entity.id);
    const id = domain === "customize" ? entity.id : entity.id.split(".")[0];
    if (existing.has(id)) continue;
    const target = targets.get(id);
    if (target) target.count++;
    else
      targets.set(
        id,
        domain === "customize"
          ? { id, name: entity.name, entity, count: 1 }
          : { id, count: 1 },
      );
  }
  return [...targets.values()];
}
