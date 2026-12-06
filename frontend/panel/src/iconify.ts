/**
 * Taking an icon from Iconify on the Icons tab: what the page works out
 * itself. Spook asks Iconify, cleans and saves; the browser never sees an
 * SVG of somebody else, only the path data Spook made of it.
 */
import type { IconifySet } from "@spook/shared/websocket/iconify-sets";

/** The codes Spook fails with when Iconify gave no usable answer. */
const ICONIFY_CODES = [
  "iconify_unreachable",
  "iconify_not_found",
  "iconify_bad_answer",
];

/** The licences of these sets, the most used first, then by name. */
export const licencesOf = (sets: readonly IconifySet[]): string[] => {
  const counts = new Map<string, number>();
  for (const found of sets) {
    if (found.license) {
      counts.set(found.license, (counts.get(found.license) ?? 0) + 1);
    }
  }
  return [...counts]
    .sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))
    .map(([license]) => license);
};

/**
 * The sets to search, by prefix: the one picked, or those under the
 * licence picked. Undefined for all of them, which Spook knows best.
 */
export const setsToSearch = (
  sets: readonly IconifySet[],
  filter: { set?: string; license?: string },
): string[] | undefined => {
  if (filter.set) {
    return [filter.set];
  }
  if (filter.license) {
    return sets
      .filter((found) => found.license === filter.license)
      .map((found) => found.prefix);
  }
  return undefined;
};

/** Why the cleaner refuses a drawing, as an upload says it too. */
const REFUSAL_CODES = [
  "too_big",
  "not_svg",
  "entities",
  "text",
  "dashes",
  "external",
  "style",
  "clip",
  "too_detailed",
  "too_deep",
  "nothing",
  "came_out_wrong",
  "unreadable",
  "unavailable",
];

/**
 * The string for why an icon cannot be taken: Iconify not answering, or
 * the cleaner refusing it, which says it like for an upload. Anything
 * else, like a command that timed out, says that asking failed: never
 * nothing at all.
 */
export const refusalKey = (code: string): string => {
  if (ICONIFY_CODES.includes(code)) {
    return `icons_page.iconify.errors.${code}`;
  }
  return REFUSAL_CODES.includes(code)
    ? `icons_page.upload.refusals.${code}`
    : "icons_page.iconify.errors.unknown";
};

/** The code a failed command came back with. */
export const errorCode = (error: unknown): string =>
  typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "unknown";

/** `lucide` and `heater` of `lucide:heater`. */
export const splitIcon = (icon: string): { prefix: string; name: string } => {
  const split = icon.indexOf(":");
  return { prefix: icon.slice(0, split), name: icon.slice(split + 1) };
};
