/**
 * What Spook's strategies hand Home Assistant: the Spook dashboard, and the
 * sections that are a piece of it.
 *
 * In the bundle, not loaded later: it is a few hundred bytes, and a chunk
 * that imports from the bundle makes Rolldown move what they share into a
 * third file, which every page then loads.
 *
 * Nothing in here comes from the home. Every card finds what it shows by
 * itself, and goes when it has nothing to say, so a big home and a small one
 * get the same few lines. What a card does by default is what these want,
 * but for its title and the length of the repairs list (`PART_OPTIONS`).
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { loadTranslations, translationKey } from "@spook/shared/localize";

/** The parts of the dashboard. Each is one of Spook's cards, and a section. */
export const PARTS = [
  "happiness",
  "repairs",
  "failed_integrations",
  "unavailable_devices",
  "batteries",
  "held_automations",
] as const;

export type Part = (typeof PARTS)[number];

/**
 * What the part is called in tags and types: `spook-<part>`, with
 * `-card` or `-badge` behind it for an element. A section strategy is that
 * itself, so this is forever once shipped.
 */
export const partName = (part: Part): `spook-${string}` =>
  `spook-${part.replace(/_/g, "-")}`;

type Card = { type: string } & Record<string, unknown>;

/**
 * What a part sets beyond its title. The repairs card lists every open
 * repair by default: twenty of them push the batteries off the screen. Five,
 * and "And 15 more" that leads to the rest, the same as the card picker
 * starts it with.
 */
const PART_OPTIONS: Partial<Record<Part, Record<string, unknown>>> = {
  repairs: { max_issues: 5 },
};

/** Home Assistant's sections view takes grid sections of cards. */
interface Section {
  type: "grid";
  cards: Card[];
}

/** The core cards for what Spook has no card for. Administrators only. */
const CORE_CARDS: Card[] = [
  { type: "updates", hide_empty: true },
  { type: "discovered-devices", hide_empty: true },
];

/**
 * The card of a part, with a title in the language of whoever opens it. The
 * happiness card goes without: the ghost and his mood say what it is.
 *
 * Without Spook's strings, a card goes without a title too: a dashboard
 * that shows beats one that waits for its titles.
 */
const card = async (hass: HomeAssistant, part: Part): Promise<Card> => {
  const type = `custom:${partName(part)}-card`;
  if (part === "happiness") {
    return { type };
  }

  const options = PART_OPTIONS[part];

  // The `localize` that comes back, not the one of `hass`: that `hass` is
  // from before the strings loaded, and Home Assistant only hands out a new
  // one later.
  let localize;
  try {
    localize = await loadTranslations(hass);
  } catch (error) {
    console.error("Spook could not load its strings", error);
    return { type, ...options };
  }

  return {
    type,
    ...options,
    title: localize(translationKey(`spook_dashboard.${part}`)),
  };
};

/**
 * One card, alone in a section. No heading card: Home Assistant hides a
 * section once every card in it is hidden, and a heading would keep an
 * empty one standing.
 */
export const cardSection = async (
  hass: HomeAssistant,
  part: Part,
): Promise<Section> => ({ type: "grid", cards: [await card(hass, part)] });

export const dashboardConfig = async (hass: HomeAssistant) => {
  const [happiness, ...rest] = await Promise.all(
    PARTS.map((part) => cardSection(hass, part)),
  );

  return {
    views: [
      {
        // A name, not a word to translate. Shows once somebody takes
        // control, where a view without a title is "Unnamed view".
        title: "Spook",
        type: "sections",
        max_columns: 3,
        // Counts, gone at zero. On a phone, the cards they count can be a
        // few screens down.
        badges: PARTS.filter((part) => part !== "happiness").map((part) => ({
          type: `custom:${partName(part)}-badge`,
        })),
        sections: [
          { ...happiness, cards: [...happiness.cards, ...CORE_CARDS] },
          ...rest,
        ],
      },
    ],
  };
};
