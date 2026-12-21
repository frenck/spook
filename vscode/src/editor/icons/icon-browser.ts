import { compareText } from "../../i18n.ts";
import { iconChoices, type IconChoice } from "./icon-catalog.ts";

// Start with familiar Home Assistant icons. Name and keyword matches still
// take priority when searching, including within a single custom set.
const common = new Map(
  [
    "home",
    "lightbulb",
    "lamp",
    "power",
    "thermometer",
    "fan",
    "door",
    "window-open",
    "lock",
    "camera",
    "motion-sensor",
    "water",
    "weather-sunny",
    "flash",
    "battery",
    "bell",
    "speaker",
    "television",
    "sofa",
    "bed",
    "garage",
    "car",
    "account",
    "cog",
  ].map((name, index) => [name, index]),
);

export function iconBrowser(icons: IconChoice[]) {
  const ranks = new Map(
    icons.map(({ id }) => [id, common.get(id.split(":")[1]) ?? common.size]),
  );
  const ordered = icons
    .slice()
    .sort(
      (a, b) => ranks.get(a.id)! - ranks.get(b.id)! || compareText(a.id, b.id),
    );
  const groups = new Map<string, IconChoice[]>();
  for (const icon of ordered) {
    const prefix = icon.id.split(":")[0];
    const group = groups.get(prefix);
    if (group) group.push(icon);
    else groups.set(prefix, [icon]);
  }
  return {
    sets: [...groups.keys()].sort(),
    search(query: string, set = "") {
      const choices = set ? (groups.get(set) ?? []) : ordered;
      return query ? iconChoices(choices, query, choices.length) : choices;
    },
  };
}
