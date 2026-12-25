import { isMap, isPair, isScalar, type Node, visit } from "yaml";

import units from "./units.json" with { type: "json" };

const domains = new Set([
  "sensor",
  "number",
  "binary_sensor",
  "input_number",
  "input_text",
]);
export function unitValues(root: Node | null, start: number, area: string) {
  let choices: string[] | undefined;
  visit(root, {
    Pair(_, pair, path) {
      if (
        !isScalar(pair.key) ||
        pair.key.value !== "unit_of_measurement" ||
        !isScalar(pair.value) ||
        pair.value.range?.[0] !== start
      )
        return;
      const map = path.at(-1);
      if (!isMap(map) || map.flow || map.tag) return;
      // Use the nearest platform, including entity IDs in customize sections.
      let domain = area.split(":")[0];
      for (const parent of path) {
        if (
          !isPair(parent) ||
          !isScalar(parent.key) ||
          typeof parent.key.value !== "string"
        )
          continue;
        const name = parent.key.value.split(/[ .]/)[0];
        if (domains.has(name)) domain = name;
      }
      if (domain === "binary_sensor") return visit.BREAK;
      const deviceClass = map.get("device_class", true);
      const classes: Record<string, string[]> =
        domain === "number" ? units.number : units.sensor;
      choices =
        isScalar(deviceClass) &&
        !deviceClass.tag &&
        typeof deviceClass.value === "string" &&
        Object.hasOwn(classes, deviceClass.value)
          ? classes[deviceClass.value]
          : units.all;
      return visit.BREAK;
    },
  });
  return choices;
}
