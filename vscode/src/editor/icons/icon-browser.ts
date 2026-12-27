import { compareText } from "../../i18n.ts";
import { type IconChoice, iconChoices } from "./icon-catalog.ts";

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
  const ordered = icons
    .map((icon) => ({
      icon,
      rank: common.get(icon.id.split(":")[1]) ?? common.size,
    }))
    .sort((a, b) => a.rank - b.rank || compareText(a.icon.id, b.icon.id))
    .map(({ icon }) => icon);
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
