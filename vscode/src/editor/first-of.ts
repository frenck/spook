import { t } from "../i18n.ts";

// A short list in a hover says how much it leaves out.
export function firstOf(lines: readonly string[], limit: number): string[] {
  if (lines.length <= limit) return [...lines];

  return [...lines.slice(0, limit), t("… {0} more", lines.length - limit)];
}
