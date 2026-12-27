import { isScalar, type YAMLMap } from "yaml";

// Counts only. Never retain an alias, action name or user-defined key.
export function conventions() {
  return {
    automations: 0,
    scripts: 0,
    inlinePackages: 0,
    blueprintInstances: 0,
    automationIds: { numeric: 0, snakeCase: 0, other: 0, absent: 0 },
    aliases: { colon: 0, dash: 0, other: 0 },
    automationKeys: { plural: 0, singular: 0, mixed: 0 },
    modes: { single: 0, restart: 0, queued: 0, parallel: 0 },
    scriptFields: 0,
  };
}
export type Conventions = ReturnType<typeof conventions>;

function idStyle(id: string | undefined, body: YAMLMap) {
  if (!id) return body.has("id") ? "other" : "absent";
  if (/^\d+$/.test(id)) return "numeric";
  return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(id) ? "snakeCase" : "other";
}

export function observeDefinition(
  counts: Conventions,
  kind: "automation" | "script",
  body: YAMLMap,
  id: string | undefined,
  alias: string | undefined,
) {
  if (kind === "automation") {
    counts.automations++;
    counts.automationIds[idStyle(id, body)]++;
    const plural =
      body.has("triggers") || body.has("actions") || body.has("conditions");
    const singular =
      body.has("trigger") || body.has("action") || body.has("condition");
    if (singular || plural)
      counts.automationKeys[
        plural && singular ? "mixed" : plural ? "plural" : "singular"
      ]++;
  } else {
    counts.scripts++;
    if (body.has("fields")) counts.scriptFields++;
  }
  if (body.has("use_blueprint")) counts.blueprintInstances++;
  if (alias)
    counts.aliases[
      /:\s/.test(alias) ? "colon" : /\s[-–—]\s/.test(alias) ? "dash" : "other"
    ]++;
  const mode = body.get("mode", true);
  if (
    isScalar(mode) &&
    !mode.tag &&
    typeof mode.value === "string" &&
    Object.hasOwn(counts.modes, mode.value)
  )
    counts.modes[mode.value as keyof typeof counts.modes]++;
}
