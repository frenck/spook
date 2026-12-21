import { t } from "../../../i18n.ts";
import { displayName } from "../../../connection/home.ts";
import type { Entity } from "../../home/entities.ts";

type Member = { name: string; detail: string; description: string };

const properties = {
  state: "Current state as text",
  attributes: "Current state attributes",
  entity_id: "Full entity ID",
  name: "Display name",
  domain: "Domain of the entity",
  object_id: "Entity ID without the domain",
  last_changed: "When the state value last changed",
  last_updated: "When the state or its attributes last changed",
  last_reported: "When the state was last reported",
  context: "Context of the state change",
  state_with_unit: "Formatted state with its unit, if available",
};

// Jinja dot access looks up methods on the attribute dictionary before keys.
const methods = new Set([
  "clear",
  "copy",
  "fromkeys",
  "get",
  "items",
  "keys",
  "pop",
  "popitem",
  "setdefault",
  "update",
  "values",
]);

// Home Assistant reserves these names on the states object for Jinja.
const reserved = new Set([
  "contextfunction",
  "evalcontextfunction",
  "environmentfunction",
  "jinja_pass_arg",
]);

const identifier = /^[a-z][a-z0-9_]*$/;

export function stateMembers(path: string[], entities: Entity[]): Member[] {
  const [root, domain, object, field] = path;
  if (root !== "states" || path.length > 4) return [];
  if (path.length <= 2) {
    const choices = new Map<string, Member>();
    for (const entity of entities) {
      const [group, id, extra] = entity.id.split(".");
      if (
        extra !== undefined ||
        !id ||
        !identifier.test(group) ||
        reserved.has(group) ||
        !identifier.test(id)
      )
        continue;
      if (path.length === 1) {
        if (!choices.has(group))
          choices.set(group, {
            name: group,
            detail: t("Entity domain"),
            description: `states.${group}`,
          });
      } else if (group === domain) {
        choices.set(id, {
          name: id,
          detail: displayName(entity.name, t("Entity")),
          description: entity.id,
        });
      }
    }
    return [...choices.values()];
  }

  if (
    !identifier.test(domain) ||
    reserved.has(domain) ||
    !identifier.test(object)
  )
    return [];
  const entity = entities.find((entry) => entry.id === `${domain}.${object}`);
  if (!entity) return [];
  if (path.length === 3)
    return Object.entries(properties).map(([name, detail]) => ({
      name,
      detail: t(detail),
      description: entity.id,
    }));
  if (field !== "attributes") return [];
  return attributes(entity);
}

export function attributes(entity: Entity) {
  return [...new Set(entity.attributeNames)]
    .filter(
      (name) => /^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) && !methods.has(name),
    )
    .map((name) => ({
      name,
      detail: t("State attribute"),
      description: entity.id,
    }));
}
