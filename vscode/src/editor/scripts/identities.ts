import type { HomeData } from "../home/home-data.ts";
import { type Ownership, ownershipRows } from "../workspace/ownership.ts";

// These actions operate on scripts. Their names are not direct script calls.
export const scriptControls: ReadonlySet<string> = new Set([
  "script.turn_on",
  "script.turn_off",
  "script.toggle",
  "script.reload",
]);

export function directScript(action: string) {
  return /^script\.[a-z0-9_]+$/.test(action) && !scriptControls.has(action);
}

// A registry rename changes the entity ID, but the action keeps the script key.
export function scriptIdentities(rows: unknown) {
  return registeredScripts(ownershipRows(rows));
}

// How an action spells the script behind an entity. Null when the home does not
// say, undefined when it cannot: then the entity ID is all there is to go by.
export async function scriptAction(
  home: Pick<HomeData, "scripts" | "supportsScriptIdentities"> | undefined,
  id: string,
) {
  if (!id.startsWith("script.") || !home?.supportsScriptIdentities) return;
  const scripts = await home.scripts().catch(() => undefined);
  return scripts?.action(id) ?? null;
}

type Owners = ReadonlyMap<string, Ownership>;
type ScriptNames = {
  entity(action: string): string | undefined;
  action(entity: string): string | undefined;
};

// A home answers with a new map each time, so one map always says the same.
// Counting the users of a whole file asks for every script in it.
const known = new WeakMap<Owners, ScriptNames>();

export function registeredScripts(owners: Owners) {
  let scripts = known.get(owners);
  if (!scripts) known.set(owners, (scripts = readScripts(owners)));
  return scripts;
}

function readScripts(owners: Owners): ScriptNames {
  const entities = new Map<string, string>();
  const actions = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const [entity, { scriptKey }] of owners) {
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
