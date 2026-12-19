import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";
import { overKey, type HoverCard } from "./hover-card.ts";

type Slot = "dashboard" | "view" | "section" | "header" | "card" | "gesture";
type Help = [title: string, description: string, docs: string];
const views = "/dashboards/views/";
const sections = "/dashboards/sections/";
const cards = "/dashboards/cards/";
const gestureKey = /^(icon_)?(tap|hold|double_tap)_action$/;
const actions = "/dashboards/actions/";

const layout: Record<Slot, Record<string, Help>> = {
  dashboard: {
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
  gesture: {
    action: [
      "Gesture action",
      "Choose what happens for this gesture, such as opening more information, navigating or running an action.",
      actions,
    ],
    confirmation: [
      "Confirm action",
      "Ask for confirmation before carrying out this gesture.",
      actions,
    ],
  },
};

function help(slot: Slot, row: YAMLMap, key: string): Help | undefined {
  if (Object.hasOwn(layout[slot], key)) return layout[slot][key];
  if (slot === "card") {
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
        "Choose what happens when you " +
          title.toLowerCase() +
          (gesture[1] ? " the icon." : " the card."),
        actions,
      ];
    }
    const type = row.get("type");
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
  }
  if (slot !== "gesture") return;
  switch (row.get("action")) {
    case "perform-action":
      if (key === "perform_action")
        return [
          "Home Assistant action",
          "Run this action when the gesture occurs.",
          actions,
        ];
      if (key === "target")
        return [
          "Action target",
          "Choose which entities, devices or areas receive the action.",
          actions,
        ];
      if (key === "data")
        return [
          "Action inputs",
          "Supply the fields accepted by the selected action.",
          actions,
        ];
      break;
    case "navigate":
      if (key === "navigation_path")
        return [
          "Navigation destination",
          "Open this path inside Home Assistant.",
          actions,
        ];
      if (key === "navigation_replace")
        return [
          "Replace current page",
          "Replace the current entry in the browser history instead of adding a new one.",
          actions,
        ];
      break;
    case "url":
      if (key === "url_path")
        return [
          "Web address",
          "Open this URL when the gesture occurs.",
          actions,
        ];
      break;
    case "more-info":
      if (key === "entity")
        return [
          "More info entity",
          "Open details for this entity instead of the card's entity.",
          actions,
        ];
  }
}

function stack(type: unknown) {
  return (
    type === "grid" || type === "horizontal-stack" || type === "vertical-stack"
  );
}

// Follow only layout slots. Data passed to an action and custom card options
// can have exactly the same shape as a dashboard.
function child(slot: Slot, row: YAMLMap, key: string): Slot | undefined {
  if (slot === "dashboard" && key === "views") return "view";
  if (slot === "view" && key === "sections") return "section";
  if (slot === "view" && key === "header") return "header";
  if ((slot === "view" || slot === "section") && key === "cards") return "card";
  if (slot === "header" && key === "card") return "card";
  if (slot !== "card") return;
  if (key === "cards" && stack(row.get("type"))) return "card";
  if (key === "card" && row.get("type") === "conditional") return "card";
  if (gestureKey.test(key)) return "gesture";
}

export function dashboardHover(text: string, offset: number) {
  if (!overKey(text, offset)) return;
  const doc = parseDocument(text, {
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
    for (const { key, value } of row.items) {
      if (
        !isScalar(key) ||
        !key.range ||
        key.tag ||
        typeof key.value !== "string"
      )
        continue;
      const [start, end] = key.range;
      if (offset >= start && offset < end) {
        const info = help(slot, row, key.value);
        if (!info) return;
        const [title, description, docs] = info;
        return {
          start,
          end,
          card: { kind: "field", title, description, docs },
        };
      }
      const next = child(slot, row, key.value);
      if (!next) continue;
      if (key.value === "card" || next === "header" || next === "gesture") {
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
