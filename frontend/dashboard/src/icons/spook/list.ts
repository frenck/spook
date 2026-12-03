/**
 * The list of the `spook:` icons for the icon picker: the English keywords,
 * and the keywords in the language of the person picking.
 *
 * The picker searches names and keywords in English only, the way Material
 * Design Icons has them, and asks a set for its list without saying which
 * language. So the language is read from Home Assistant at the moment the
 * picker asks, once a page: the picker keeps the list.
 *
 * Every language is a chunk of its own. Only English, which is in the list
 * itself, and the one of the user load. A language without a translation
 * yet gets English, and nothing is said about it.
 */
import type { IconListItem } from "../../icon-loader";

// Weblate writes these, from `en.json` next to them. English comes from the
// list itself, with the same words, so that file is left out.
const translations = import.meta.glob<Record<string, string>>(
  ["../../../../../design/icons/keywords/*.json", "!**/en.json"],
  { import: "default" },
);

const byLanguage = new Map<string, () => Promise<Record<string, string>>>(
  Object.entries(translations).map(([file, load]) => [
    file.replace(/^.*\//, "").replace(/\.json$/, ""),
    load,
  ]),
);

/** The language Home Assistant is shown in for this user, right now. */
export const userLanguage = (): string | undefined =>
  (
    document.querySelector("home-assistant") as
      (Element & { hass?: { language?: string } }) | null
  )?.hass?.language;

/**
 * The file of a language: the language itself, like `pt-BR`, or else the
 * language it is a variant of, like `de` for `de-CH`. Not across a script:
 * `sr-Latn` is not `sr`, which is Cyrillic. English has none.
 */
export const translationFor = (
  language: string | undefined,
): (() => Promise<Record<string, string>>) | undefined => {
  if (!language) {
    return undefined;
  }

  const [base, variant] = language.split("-");
  const script = variant !== undefined && /^[A-Z][a-z]{3}$/.test(variant);
  return (
    byLanguage.get(language) ?? (script ? undefined : byLanguage.get(base!))
  );
};

/**
 * The keywords of a translation, one string an icon. Split on the comma of
 * the language too: `，` and `、` in Chinese and Japanese, `،` in Arabic.
 */
export const splitKeywords = (keywords: string): string[] =>
  keywords
    .split(/[,，、،;；]/)
    .map((keyword) => keyword.trim().toLowerCase())
    .filter(Boolean);

/**
 * The picker turns the spaces of a search into hyphens, `robot stofzuiger`
 * into `robot-stofzuiger`, and then looks for that in the keywords. A
 * keyword of more than one word gets its hyphenated twin, so it is found
 * when typed as words.
 */
export const searchable = (keywords: string[]): string[] => {
  const words = new Set<string>();
  for (const keyword of keywords) {
    words.add(keyword);
    if (/\s/.test(keyword)) {
      words.add(keyword.replace(/\s+/g, "-"));
    }
  }
  return [...words];
};

export const withLanguage = (
  list: IconListItem[],
  translated: Record<string, string>,
): IconListItem[] =>
  list.map((icon) => {
    const own =
      Object.prototype.hasOwnProperty.call(translated, icon.name) &&
      typeof translated[icon.name] === "string"
        ? splitKeywords(translated[icon.name]!)
        : [];
    return {
      name: icon.name,
      keywords: searchable([...(icon.keywords ?? []), ...own]),
    };
  });

export const iconList = async (): Promise<IconListItem[]> => {
  const { default: names } =
    await import("../../../../../custom_components/spook/icon_sets/spook.json");

  let translated: Record<string, string> = {};
  try {
    translated = (await translationFor(userLanguage())?.()) ?? {};
  } catch {
    // A chunk that does not load, offline or after an update: English is
    // still a list to pick from.
  }

  return withLanguage(names.icons, translated);
};
