import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { cardFields } from "../dashboards/card-fields.ts";
import {
  cardChoices,
  cardOptionPosition,
} from "../dashboards/card-options/position.ts";
import { cardPosition, stack } from "../dashboards/card-position.ts";
import { cardTypes } from "../dashboards/card-types.ts";
import {
  gestureAction,
  gestureDocs as actions,
  gestureFields,
} from "../dashboards/gestures/catalog.ts";
import { gesturePosition } from "../dashboards/gestures/position.ts";
import { visibilityChoices } from "../dashboards/visibility/catalog.ts";
import { visibilityPosition } from "../dashboards/visibility/position.ts";
import { type HoverCard, overKey } from "./hover-card.ts";

type Slot =
  "dashboard" | "view" | "section" | "sidebar" | "header" | "card" | "gesture";
type Help = [title: string, description: string, docs: string];
const views = "/dashboards/views/";
const sections = "/dashboards/sections/";
const cards = "/dashboards/cards/";
const gestureKey = /^(icon_)?(tap|hold|double_tap)_action$/;

const layout: Record<Slot, Record<string, Help>> = {
  dashboard: {
    strategy: [
      "Dashboard strategy",
      "This YAML stores the strategy settings. Open the dashboard in Home Assistant to see the views and cards generated from these settings.",
      "/dashboards/dashboards/",
    ],
    views: [
      "Dashboard views",
      "Organize the dashboard into tabs. Each view has its own layout and URL.",
      views,
    ],
    title: [
      "Dashboard title",
      "Name this dashboard.",
      "/dashboards/dashboards/",
    ],
  },
  view: {
    strategy: [
      "View strategy",
      "This YAML stores the strategy settings for this view. Open the view in Home Assistant to see the generated layout and cards.",
      views,
    ],
    title: ["View title", "Name this view in the dashboard tab bar.", views],
    type: [
      "View layout",
      "Choose how Home Assistant places the cards. A panel view displays one card at full width.",
      views,
    ],
    path: [
      "View path",
      "Set the URL segment for this view. A descriptive path keeps links stable when you reorder views.",
      views,
    ],
    icon: [
      "View icon",
      "Show an icon in the tab bar in place of the title.",
      views,
    ],
    visible: [
      "Tab visibility",
      "Choose who sees this tab. Hiding it still allows access through its URL.",
      views,
    ],
    subview: [
      "Subview",
      "Hide this view from the tab bar and show a back button. Open it with a navigation action.",
      views,
    ],
    back_path: [
      "Back destination",
      "Choose where the back button on this subview takes you.",
      views,
    ],
    badges: [
      "View badges",
      "Show compact pieces of information above the cards.",
      "/dashboards/badges/",
    ],
    sections: [
      "View sections",
      "Group related cards on a grid in the sections layout.",
      sections,
    ],
    cards: [
      "View cards",
      "List the cards displayed directly in this view.",
      cards,
    ],
    header: [
      "View header",
      "Arrange the header card and badges above the sections.",
      sections,
    ],
    theme: ["View theme", "Apply a theme when this view is open.", views],
    background: [
      "View background",
      "Customize the image behind this view.",
      views,
    ],
  },
  section: {
    type: [
      "Section layout",
      "Choose how this section arranges its cards.",
      sections,
    ],
    cards: [
      "Section cards",
      "Group these cards together in this section.",
      sections,
    ],
    visibility: [
      "Section visibility",
      "Set the conditions that must pass for this section to appear.",
      sections,
    ],
    theme: ["Section theme", "Override the theme for this section.", sections],
    background: [
      "Section background",
      "Style the area behind this section's cards.",
      sections,
    ],
  },
  sidebar: {},
  header: {
    card: [
      "Header card",
      "Place this card above the sections in the view.",
      sections,
    ],
    badges_position: [
      "Badge placement",
      "Choose where badges appear in the header.",
      sections,
    ],
  },
  card: {
    type: [
      "Card type",
      "Choose the card that displays this information or controls a device.",
      cards,
    ],
    entity: [
      "Card entity",
      "Select the entity this card displays or controls.",
      cards,
    ],
    entities: [
      "Card entities",
      "List the entities this card uses. Individual entries may have display settings.",
      cards,
    ],
    name: [
      "Display name",
      "Customize the name shown here without renaming the entity.",
      "/dashboards/naming/",
    ],
    icon: [
      "Display icon",
      "Override the icon shown here without changing the entity.",
      cards,
    ],
    visibility: [
      "Card visibility",
      "Set the conditions that must pass for this card to appear.",
      cards,
    ],
    features: [
      "Card features",
      "Add controls for capabilities of the selected entity.",
      "/dashboards/features/",
    ],
    grid_options: [
      "Card size",
      "Set how many columns and rows this card occupies in a section.",
      cards,
    ],
  },
  gesture: {},
};

function help(slot: Slot, row: YAMLMap, key: string): Help | undefined {
  const common = Object.hasOwn(layout[slot], key)
    ? layout[slot][key]
    : undefined;
  if (slot === "card") {
    const type = row.get("type");
    const fields = typeof type === "string" ? cardFields(type) : {};
    const description = Object.hasOwn(fields, key) ? fields[key] : undefined;
    const docs =
      typeof type === "string" && Object.hasOwn(cardTypes, type)
        ? (cardTypes[type].docs ?? cards)
        : cards;
    if (common) {
      // Keep general layout and naming guidance. The entity, icon and
      // feature keys can mean different things on different cards.
      if (
        description &&
        ["entity", "entities", "icon", "features"].includes(key)
      )
        return [common[0], description, common[2] === cards ? docs : common[2]];
      return common;
    }
    const gesture = gestureKey.exec(key);
    if (gesture) {
      const title =
        gesture[2] === "double_tap"
          ? "Double tap"
          : gesture[2] === "hold"
            ? "Hold"
            : "Tap";
      return [
        title + (gesture[1] ? " on icon" : " action"),
        description ??
          "Choose what happens when you " +
            title.toLowerCase() +
            (gesture[1] ? " the icon." : " the card."),
        actions,
      ];
    }
    if (key === "cards" && stack(type))
      return [
        "Nested cards",
        "Arrange these cards together inside the parent card.",
        cards,
      ];
    if (type === "conditional") {
      if (key === "conditions")
        return [
          "Display conditions",
          "Show the nested card only when all these checks pass.",
          "/dashboards/conditional/",
        ];
      if (key === "card")
        return [
          "Conditional card",
          "Display this card when the conditions pass.",
          "/dashboards/conditional/",
        ];
    }
    if (description) return [key, description, docs];
  }
  if (slot !== "gesture") return common;
  const action = row.get("action");
  const field = gestureFields(
    typeof action === "string" ? action : undefined,
  ).find((field) => field.key === key);
  if (field) return [field.title, field.description, actions];
}

// Follow only layout slots. Data passed to an action and custom card options
// can have exactly the same shape as a dashboard.
function child(slot: Slot, row: YAMLMap, key: string): Slot | undefined {
  if (slot === "dashboard" && key === "views") return "view";
  if (slot === "view" && key === "sidebar") return "sidebar";
  if ((slot === "view" || slot === "sidebar") && key === "sections")
    return "section";
  if (slot === "view" && key === "header") return "header";
  if ((slot === "view" || slot === "section") && key === "cards") return "card";
  if (slot === "header" && key === "card") return "card";
  if (slot !== "card") return;
  if (key === "cards" && stack(row.get("type"))) return "card";
  if (
    key === "card" &&
    (row.get("type") === "conditional" || row.get("type") === "entity-filter")
  )
    return "card";
  if (gestureKey.test(key)) return "gesture";
}

function choiceFacts(choices?: readonly (string | boolean)[]) {
  if (!choices?.length) return {};
  const value =
    choices.length > 6
      ? t(
          "{0} and {1} more",
          choices.slice(0, 5).join(", "),
          choices.length - 5,
        )
      : choices.join(", ");
  return { facts: [{ label: t("Suggestions"), value }] };
}

export function dashboardHover(
  text: string,
  offset: number,
  original?: ReturnType<typeof parseDocument>,
) {
  const type = cardPosition(text, offset);
  if (type && offset < type.end && !type.suffix) {
    const { word, start, end } = type;
    const known = Object.hasOwn(cardTypes, word) ? cardTypes[word] : undefined;
    const custom = word.startsWith("custom:");
    const card: HoverCard = {
      kind: "option",
      id: word,
      title: t(known?.title ?? (custom ? "Custom card" : "Dashboard card")),
      description: t(
        known?.description ??
          (custom
            ? "This custom card defines its own settings. Spook leaves them unchecked. Open the dashboard in Home Assistant to verify that the card loads."
            : "Spook has no description for this card type. Check the name against the cards available in your Home Assistant version."),
      ),
      docs: known?.docs ?? (custom ? undefined : cards),
    };
    return { start, end, card };
  }
  const condition = visibilityPosition(text, offset);
  if (condition && offset >= condition.start && offset < condition.end) {
    const { start, end, word } = condition;
    const key = condition.kind === "key";
    const choices = visibilityChoices(condition);
    if (Object.hasOwn(choices, word)) {
      const card: HoverCard = {
        kind: key
          ? "field"
          : condition.kind === "option"
            ? "option"
            : "condition",
        title: word,
        description: t(choices[word]),
        docs: "/dashboards/conditional/",
      };
      return { start, end, card };
    }
  }
  if (!overKey(text, offset)) {
    const option = cardOptionPosition(text, offset);
    if (option && offset >= option.start && offset < option.end) {
      const { start, end, type, key, choices } = option;
      const title = text.slice(start, end);
      if (choices.some((choice) => String(choice) === title)) {
        const description = cardFields(type)[key];
        const card: HoverCard = {
          kind: "option",
          title,
          id: t(cardTypes[type].title) + " · " + key,
          description: description && t(description),
          docs: cardTypes[type].docs ?? cards,
          ...choiceFacts(choices),
        };
        return { start, end, card };
      }
    }
    if (
      !text.includes("_action") ||
      !/\baction['"]?\s*:\s*['"]?[a-z-]*$/.test(
        text.slice(Math.max(0, offset - 80), offset),
      )
    )
      return;
    const slot = gesturePosition(text, offset);
    if (slot?.kind !== "value" || offset >= slot.end || offset < slot.start)
      return;
    const value = text.slice(slot.start, slot.end);
    const row = gestureAction(value);
    if (!row) return;
    const card: HoverCard = {
      kind: "option",
      title: t(row.title),
      id: value,
      description: t(row.description),
      docs: actions,
    };
    return { start: slot.start, end: slot.end, card };
  }
  const doc =
    original ??
    parseDocument(text, {
      stringKeys: true,
      prettyErrors: false,
      logLevel: "error",
    });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return;
  type Match = { start: number; end: number; card: HoverCard };
  function locate(row: YAMLMap, slot: Slot): Match | undefined {
    if (
      !row.range ||
      offset < row.range[0] ||
      offset >= row.range[1] ||
      row.anchor ||
      row.tag
    )
      return;
    if (slot === "card" || slot === "view" || slot === "section") {
      const type = row.get("type");
      if (
        row.has("type") &&
        (typeof type !== "string" || type.startsWith("custom:"))
      )
        return;
    }
    const generated = row.has("strategy");
    for (const { key, value } of row.items) {
      if (
        !isScalar(key) ||
        !key.range ||
        key.tag ||
        typeof key.value !== "string" ||
        (generated && key.value !== "strategy")
      )
        continue;
      const [start, end] = key.range;
      if (offset >= start && offset < end) {
        const info = help(slot, row, key.value);
        if (!info) return;
        const [title, description, docs] = info;
        const type = row.get("type");
        const options =
          slot === "card" && typeof type === "string"
            ? (cardChoices(type, key.value) ??
              cardChoices(type, key.value, true))
            : undefined;
        return {
          start,
          end,
          card: {
            kind: "field",
            title: t(title),
            description: t(description),
            docs,
            ...choiceFacts(options),
          },
        };
      }
      const next = child(slot, row, key.value);
      if (!next) continue;
      if (
        key.value === "card" ||
        next === "header" ||
        next === "sidebar" ||
        next === "gesture"
      ) {
        if (isMap(value)) {
          const found = locate(value, next);
          if (found) return found;
        }
      } else if (isSeq(value) && !value.anchor && !value.tag) {
        for (const item of value.items)
          if (isMap(item)) {
            const found = locate(item, next);
            if (found) return found;
          }
      }
    }
  }
  return locate(doc.contents, "dashboard");
}
