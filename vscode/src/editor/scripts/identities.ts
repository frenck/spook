import { ownershipRows } from "../workspace/ownership.ts";

const controls = new Set([
  "script.turn_on",
  "script.turn_off",
  "script.toggle",
  "script.reload",
]);

export function directScript(action: string) {
  return /^script\.[a-z0-9_]+$/.test(action) && !controls.has(action);
}

// A registry rename changes the entity ID, but the action keeps the script key.
export function scriptIdentities(rows: unknown) {
  const entities = new Map<string, string>();
  const actions = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const [entity, { scriptKey }] of ownershipRows(rows)) {
    if (!entity.startsWith("script.") || !scriptKey) continue;
    const action = "script." + scriptKey;
    if (!directScript(action)) continue;
    if (entities.has(action)) ambiguous.add(action);
    entities.set(action, entity);
    actions.set(entity, action);
  }
  return {
    entity(action: string) {
      return ambiguous.has(action) ? undefined : entities.get(action);
    },
    action(entity: string) {
      const action = actions.get(entity);
      return action && !ambiguous.has(action) ? action : undefined;
    },
  };
}
