// Home Assistant dashboard documentation and frontend 20261125.5.
// An entry in these lists is an entity ID, or a mapping with its own options.
type Fields = Record<string, string>;
type Choices = readonly (string | boolean)[];

const entity = { entity: "Choose the entity to display." };
const name = { name: "Override the displayed entity name." };
const icon = { icon: "Override the entity icon." };
const image = { image: "Override the entity picture." };
const color = { color: "Choose the color used for active entities." };
const actions = {
  tap_action: "Choose what happens when you tap this item.",
  hold_action: "Choose what happens when you press and hold this item.",
  double_tap_action: "Choose what happens when you tap this item twice.",
};
const time_format = { time_format: "Choose how to display timestamps." };
const show_name = { show_name: "Display the entity name." };
const show_icon = { show_icon: "Display the entity icon." };
const show_state = { show_state: "Display the entity state." };
const attribute = {
  attribute: "Display an attribute instead of the entity state.",
  prefix: "Show text before the value.",
  suffix: "Show text after the value.",
};
const state_content = {
  state_content:
    "Choose what to show as the state, such as last_changed or an attribute.",
};
const conditions = "List the conditions that must pass to show this item.";
const graph = {
  ...entity,
  ...name,
  color: "Set the color of this entity.",
};
const marker = {
  label_mode: "Choose what the marker shows.",
  attribute: "Choose the attribute to show when label_mode is attribute.",
  unit: "Override the displayed unit of measurement.",
  focus: "Keep this in view when the map moves and zooms.",
};
const label = {
  name: "Set the label of the row.",
  icon: "Choose the icon of the row.",
};
const action_name = { action_name: "Set the label of the button." };
const filter = {
  conditions,
  state_filter: "List legacy state filters. Use conditions for new filters.",
};

// The options without a type, per list. Cards use their own type as the name.
const lists: Record<string, Fields> = {
  entities: {
    ...entity,
    ...name,
    ...icon,
    ...image,
    secondary_info: "Show extra information below the name.",
    ...time_format,
    ...color,
    ...action_name,
    ...actions,
    confirmation: "Ask for confirmation before the button in this row runs.",
  },
  buttons: {
    ...entity,
    ...name,
    ...icon,
    ...image,
    ...show_name,
    ...show_icon,
    ...actions,
  },
  glance: {
    ...entity,
    ...name,
    ...icon,
    ...image,
    ...show_state,
    show_last_changed:
      "Show when the state last changed instead of the state itself.",
    ...time_format,
    ...color,
    ...actions,
  },
  "picture-glance": {
    ...entity,
    ...icon,
    ...attribute,
    ...show_state,
    ...actions,
  },
  "history-graph": graph,
  "statistics-graph": graph,
  distribution: graph,
  map: { ...graph, ...marker },
  geo_location_sources: {
    source: "Choose a geolocation source, or all to use every source.",
    ...marker,
  },
  badges: {
    ...entity,
    ...name,
    ...icon,
    ...color,
    ...show_name,
    ...show_state,
    ...show_icon,
    show_entity_picture:
      "Use the entity picture in place of its icon when available.",
    ...state_content,
    ...time_format,
    ...actions,
    visibility: conditions,
  },
  "badge-filter": { ...entity, ...name, ...icon, ...filter },
  heading: {
    ...entity,
    ...name,
    ...icon,
    ...color,
    ...show_state,
    ...show_icon,
    ...state_content,
    ...actions,
    visibility: conditions,
  },
};

const text = {
  text: "Set the text of the badge.",
  icon: "Choose the icon of the badge.",
  color: "Set the color of the badge.",
  ...actions,
  visibility: conditions,
};
const energy = {
  title: "Show a title above the energy data.",
  visibility: conditions,
};
const typeHelp: Record<string, string> = {
  entities: "Choose a special row, such as a divider, button or attribute.",
  badges: "Choose the badge type.",
  heading: "Choose the badge type.",
};
const types: Record<string, Record<string, Fields>> = {
  entities: {
    attribute: { ...entity, ...attribute, ...name, ...icon, ...time_format },
    button: { ...entity, ...label, ...action_name, ...actions },
    buttons: {
      entities: "List entity IDs or individual entity configurations.",
    },
    cast: {
      dashboard: "Choose the dashboard to cast.",
      view: "Choose the view to cast.",
      ...label,
      hide_if_unavailable: "Hide the row when casting is not available.",
    },
    conditional: {
      conditions,
      row: "Configure the row to display when the conditions pass.",
    },
    divider: { style: "Style the divider with CSS." },
    "perform-action": {
      ...label,
      ...action_name,
      action: "Choose the action the button runs.",
      data: "Set the data to send with the action.",
    },
    section: { label: "Set the heading of the section." },
    "simple-entity": lists.entities,
    text: { ...label, text: "Set the text at the end of the row." },
    weblink: {
      url: "Set the address to open.",
      ...label,
      new_tab: "Open the link in a new tab.",
      download: "Download the file behind the link.",
    },
  },
  badges: {
    entity: lists.badges,
    alert: {
      ...entity,
      ...name,
      ...icon,
      alert_color: "Choose the background color while the alert is active.",
      clear_color: "Choose the background color when the alert is clear.",
      pulse: "Animate the background while the alert is active.",
      ...show_name,
      ...show_state,
      ...show_icon,
      ...actions,
      visibility: conditions,
    },
    "entity-filter": { entities: "List the entities to filter.", ...filter },
    shortcut: text,
    "power-total": energy,
    "gas-total": energy,
    "water-total": energy,
  },
  heading: { entity: lists.heading, button: text },
};

const booleans = new Set([
  "show_name",
  "show_icon",
  "show_state",
  "show_last_changed",
  "show_entity_picture",
  "focus",
  "hide_if_unavailable",
  "new_tab",
  "download",
  "pulse",
]);
const values: Record<string, Choices> = {
  secondary_info: [
    "entity-id",
    "last_changed",
    "last_updated",
    "area_name",
    "floor_name",
    "device_name",
    "state",
  ],
  time_format: ["relative", "total", "date", "time", "datetime"],
  label_mode: ["name", "state", "attribute", "icon"],
};

export const rowValueKeys = new Set([
  "type",
  ...booleans,
  ...Object.keys(values),
]);

export function rowFields(list: string, type?: string): Fields {
  if (!Object.hasOwn(lists, list)) return {};
  const special = Object.hasOwn(types, list) ? types[list] : undefined;
  if (!special) return type === undefined ? lists[list] : {};
  const help = { type: typeHelp[list] };
  if (type === undefined) return { ...lists[list], ...help };
  if (Object.hasOwn(special, type)) return { ...help, ...special[type] };
  // Types such as input-number-entity pick another row for the same options.
  if (list === "entities" && type.endsWith("-entity"))
    return { ...help, ...lists.entities };
  return {};
}

// A filter hands its rows to the card that displays the matching entities.
export function filterFields(list: string, type?: string): Fields {
  const fields = rowFields(list, type);
  return {
    ...(Object.keys(fields).length || type !== undefined
      ? fields
      : { ...entity, ...name, ...icon }),
    ...filter,
  };
}

export function rowChoices(list: string, key: string): Choices | undefined {
  if (key === "type")
    return Object.hasOwn(types, list) ? Object.keys(types[list]) : undefined;
  if (booleans.has(key)) return [true, false];
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

const needs: Record<string, Record<string, string[]>> = {
  entities: {
    attribute: ["entity", "attribute"],
    buttons: ["entities"],
    conditional: ["conditions", "row"],
    "perform-action": ["name", "action"],
    section: ["label"],
    text: ["name", "text"],
    weblink: ["url"],
  },
  badges: {
    entity: ["entity"],
    alert: ["entity"],
    "entity-filter": ["entities"],
  },
  heading: { entity: ["entity"] },
};

export function requiredRowFields(kind: string, type: string) {
  if (!Object.hasOwn(needs, kind)) return [];
  return Object.hasOwn(needs[kind], type) ? needs[kind][type] : [];
}
