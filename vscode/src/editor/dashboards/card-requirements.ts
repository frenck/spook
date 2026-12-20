import { isAlias, isNode, isMap, isScalar, isSeq, type YAMLMap } from "yaml";

// Each group needs one of its keys. Use the same groups to rank suggestions
// and to diagnose missing settings after checking the actual card.
const image = ["image", "image_entity", "camera_image", "state_image"];
const source = ["entities", "geo_location_sources", "show_all"];
const filter = ["conditions", "state_filter"];
const needs: Record<string, string[][]> = {
  "history-graph": [["entities"]],
  "statistics-graph": [["entities"]],
  entities: [["entities"]],
  glance: [["entities"]],
  calendar: [["entities"]],
  "entity-filter": [["entities"], filter],
  logbook: [["target", "entities"]],
  map: [source],
  statistic: [["entity"], ["stat_type"], ["period"]],
  markdown: [["content"]],
  area: [["area"]],
  iframe: [["url"]],
  conditional: [["conditions"], ["card"]],
  grid: [["cards"]],
  "horizontal-stack": [["cards"]],
  "vertical-stack": [["cards"]],
  picture: [["image", "image_entity"]],
  "picture-elements": [["elements"], image],
  "picture-glance": [["entities"], image],
};
for (const type of [
  "gauge",
  "thermostat",
  "light",
  "sensor",
  "weather-forecast",
  "alarm-panel",
  "media-control",
  "tile",
  "entity",
  "alert",
  "todo-list",
  "timer-list",
  "humidifier",
  "plant-status",
  "picture-entity",
])
  needs[type] = [["entity"]];

function groups(type: string) {
  return Object.hasOwn(needs, type) ? needs[type] : [];
}

export function requiredFields(type: string, existing: string[]) {
  const keys = groups(type)
    .filter((group) => !group.some((key) => existing.includes(key)))
    .flat();
  if (
    (type === "picture-glance" || type === "picture-elements") &&
    existing.includes("state_image") &&
    !existing.includes("entity")
  )
    keys.push("entity");
  // Existing Activity cards can still use entities. New ones use target.
  return type === "logbook" ? keys.filter((key) => key !== "entities") : keys;
}

export function indirect(node: unknown) {
  return (
    isAlias(node) ||
    (isNode(node) && (!!node.tag || !!node.anchor)) ||
    (isScalar(node) &&
      typeof node.value === "string" &&
      /\{[{%#]|\[\[\[/.test(node.value))
  );
}

function present(row: YAMLMap, key: string) {
  const node: unknown = row.get(key, true);
  if (indirect(node)) return true;
  if (isScalar(node))
    return node.value != null && node.value !== "" && node.value !== false;
  if (key === "target" && isMap(node) && node.items.length === 0) return false;
  return node !== undefined;
}

// A filter can be supplied by any entity row, including an opaque include.
function rowFilter(card: YAMLMap) {
  const rows = card.get("entities", true);
  if (!rows) return false;
  if (!isSeq(rows) || indirect(rows)) return true;
  return rows.items.some(
    (row) =>
      indirect(row) ||
      (isMap(row) &&
        (row.has("<<") ||
          row.items.some(({ key }) => indirect(key)) ||
          filter.some((key) => present(row, key)))),
  );
}

export function missingFields(
  row: YAMLMap,
  type: string,
  provided: Set<string>,
) {
  const has = (key: string) => provided.has(key) || present(row, key);
  const result = groups(type).filter((group) => {
    if (group === filter && rowFilter(row)) return false;
    return !group.some((key) => {
      const node = row.get(key, true);
      if (
        group === source &&
        key === "entities" &&
        isSeq(node) &&
        !indirect(node) &&
        !node.items.length
      )
        return provided.has(key);
      return has(key);
    });
  });
  const stateImage = row.get("state_image", true);
  if (
    (type === "picture-glance" || type === "picture-elements") &&
    !indirect(stateImage) &&
    present(row, "state_image") &&
    !has("entity")
  )
    result.push(["entity"]);

  const entity = row.get("entity", true);
  if (
    type === "picture-entity" &&
    isScalar(entity) &&
    !indirect(entity) &&
    typeof entity.value === "string" &&
    /^[a-z0-9_]+\.[a-z0-9_]+$/.test(entity.value) &&
    !/^(camera|image|person)\./.test(entity.value)
  ) {
    const choices = [
      "image",
      "camera_image",
      "state_image",
      "show_entity_picture",
    ];
    if (!choices.some(has)) result.push(choices);
  }
  return result;
}
