import { mapping } from "../../../protocol/values.ts";
import { actionName } from "../../automations/automation-rows.ts";
import { domainsOfCard } from "../../dashboards/dashboard-position.ts";
import { actionMetadata } from "../../home/action-catalog.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { entityMatch, type Match } from "../entity-filter.ts";
import type { Inventory } from "../target-health.ts";
import type { TargetReference } from "../target-references.ts";
import type { MissingItem } from "./items.ts";
import { inField, type Place, placeOf } from "./uses.ts";

// What a place takes: an entity filter like the one of an action, a number,
// or a device with triggers, conditions or actions of an integration.
type Need = { filter: unknown } | { number: true } | { integration: string };

type Catalogs = {
  services?: unknown;
  trigger?: ReadonlyMap<string, unknown>;
  condition?: ReadonlyMap<string, unknown>;
};

function domains(domain: string | string[]): Need {
  return { filter: { entity: { domain } } };
}

function platformOf({ kind, row }: Place) {
  const type =
    row?.get(kind) ?? (kind === "trigger" ? row?.get("platform") : undefined);
  return typeof type === "string" ? type : undefined;
}

// These come from the home. Without them there is less to rank by, and that
// is no reason to stop.
export async function catalogsFor(
  data: HomeData,
  places: Place[],
): Promise<Catalogs> {
  const uses = (kind: "trigger" | "condition") =>
    places.some(
      (place) => place.kind === kind && platformOf(place)?.includes("."),
    );
  const catalog = (kind: "trigger" | "condition") =>
    uses(kind)
      ? data.platforms.catalog(kind).catch(() => undefined)
      : undefined;
  const [actions, trigger, condition] = await Promise.all([
    places.some(({ kind }) => kind === "action")
      ? data.actions().catch(() => undefined)
      : undefined,
    catalog("trigger"),
    catalog("condition"),
  ]);
  return { services: actions?.services, trigger, condition };
}

function targetFilter(metadata: unknown): Need | undefined {
  if (mapping(metadata)) return { filter: metadata.target };
}

function needOf(
  place: Place,
  ref: TargetReference,
  catalogs: Catalogs,
): Need | undefined {
  const { kind, row } = place;
  if (!row) return;
  if (kind === "card") {
    const domain = domainsOfCard.get(String(row.get("type")));
    return domain && inField(place, "entity", ref)
      ? domains(domain)
      : undefined;
  }

  const name = kind === "action" ? actionName(row) : undefined;
  if (name) return targetFilter(actionMetadata(catalogs.services, name));
  if (ref.kind === "device" && inField(place, "device_id", ref)) {
    const integration = row.get("domain");
    return typeof integration === "string" ? { integration } : undefined;
  }
  if (kind !== "trigger" && kind !== "condition") return;

  const platform = platformOf(place);
  if (platform?.includes("."))
    return targetFilter(catalogs[kind]?.get(platform));
  switch (platform) {
    case "calendar":
      return domains("calendar");
    case "zone":
      return inField(place, "zone", ref)
        ? domains("zone")
        : domains(["person", "device_tracker"]);
    case "numeric_state":
      if (!inField(place, "entity_id", ref))
        return domains(["input_number", "number", "sensor"]);
      // Another number than the state can come out of these.
      return row.has("attribute") || row.has("value_template")
        ? undefined
        : { number: true };
    default:
      return;
  }
}

function numberMatch({ state, unit }: Entity): Match {
  if (unit) return "yes";
  if (!state || state === "unavailable" || state === "unknown")
    return "unknown";
  return Number.isFinite(Number(state)) ? "yes" : "no";
}

function entityFits(need: Need, { states, registry }: Inventory, id: string) {
  const entity = states.get(id) ?? { id, state: "" };
  if ("number" in need) return numberMatch(entity);
  if ("integration" in need) return "unknown";
  return entityMatch(need.filter, entity, registry.lookup("entity", id));
}

function allTogether(matches: Match[]): Match {
  if (matches.includes("no")) return "no";
  return matches.length && matches.every((match) => match === "yes")
    ? "yes"
    : "unknown";
}

// A device or a place fits when one of its entities does.
function groupFits(
  need: Need,
  inventory: Inventory,
  kind: MissingItem["kind"],
  id: string,
): Match {
  const { registry } = inventory;
  const members = (registry.members?.(kind, id) ?? []).filter(
    (member) => !registry.lookup("entity", member)?.disabled,
  );
  if ("integration" in need) {
    const { integration } = need;
    const own = registry.lookup(kind, id)?.integrations?.includes(integration);
    return own || members.some((member) => member.startsWith(integration + "."))
      ? "yes"
      : "unknown";
  }
  const matches = members.map((member) => entityFits(need, inventory, member));
  if (matches.includes("yes")) return "yes";
  return matches.length && matches.every((match) => match === "no")
    ? "no"
    : "unknown";
}

// A filter that takes everything says nothing about what fits.
function takesAll(need: Need) {
  return (
    "filter" in need &&
    entityMatch(need.filter, { id: "none.none", state: "" }) === "yes"
  );
}

// Something used in more places has to fit all of them.
export function fitsWhereUsed(
  item: Pick<MissingItem, "kind" | "refs">,
  places: Place[],
  catalogs: Catalogs,
  inventory: Inventory,
) {
  const needs = item.refs.flatMap((ref) => {
    const place = placeOf(places, ref);
    const need = place && needOf(place, ref, catalogs);
    return need && !takesAll(need) ? [need] : [];
  });
  if (!needs.length) return;
  return (id: string) =>
    allTogether(
      needs.map((need) =>
        item.kind === "entity"
          ? entityFits(need, inventory, id)
          : groupFits(need, inventory, item.kind, id),
      ),
    );
}
