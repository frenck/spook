import { displayName } from "../../../connection/home.ts";
import type { HomeData } from "../../home/home-data.ts";
import type { Details } from "./inputs.ts";

// What the home knows, or nothing when it cannot say.
export async function detailsOf(
  data: HomeData | undefined,
): Promise<Details | undefined> {
  const inventory = await data?.inventory().catch(() => undefined);
  if (!inventory) return;
  const { registry, states } = inventory;
  const names = await data?.entityKinds().catch(() => undefined);
  return {
    has: (kind, id) =>
      !!registry.lookup(kind, id) || (kind === "entity" && states.has(id)),
    name: (kind, id) =>
      (kind === "entity" && states.get(id)?.name) ||
      registry.lookup(kind, id)?.name,
    deviceClass: (entity) => states.get(entity)?.deviceClass,
    unit: (entity) => states.get(entity)?.unit,
    integration(device) {
      const integrations = registry.lookup("device", device)?.integrations;
      return integrations?.length === 1 ? integrations[0] : undefined;
    },
    entityKind(domain, deviceClass = "_") {
      const key = `component.${domain}.entity_component.${deviceClass}.name`;
      return displayName(names?.[key], "") || undefined;
    },
  };
}
