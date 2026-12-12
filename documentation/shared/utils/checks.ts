/**
 * How many checks Spook does, read from the catalogue of the integration.
 *
 * Spook's own rules are lines like `"unknown_notify_groups": WEIGHT_BROKEN,`.
 * What it reads from Home Assistant is a `Check(...)` each, with the key as
 * text or as a constant.
 */
export function countChecks(catalogue: string): number {
  const rules = catalogue.match(/^\s+"[a-z_]+": WEIGHT_/gm) ?? [];
  const outside = catalogue.match(/\bCheck\(\s*("[a-z_]+"|[A-Z_]+),/g) ?? [];

  return rules.length + outside.length;
}
