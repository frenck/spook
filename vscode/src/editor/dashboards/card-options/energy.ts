// Home Assistant energy card editors and renderers, frontend 20261125.5.
type Options = Record<string, Record<string, readonly (string | boolean)[]>>;
const flag = [true, false] as const;
const combined = { combine_sources: flag };
const sources = { ...combined, show_legend: flag, expand_legend: flag };
const sankey = {
  ...combined,
  layout: ["auto", "vertical", "horizontal"],
  group_by_area: flag,
  group_by_floor: flag,
  show_values: flag,
};

export const energyOptions: Options = {
  "energy-date-selection": {
    vertical_opening_direction: ["auto", "up", "down"],
    opening_direction: ["auto", "right", "left", "center"],
    disable_compare: flag,
    show_combine_sources: flag,
  },
  "energy-distribution": { link_dashboard: flag },
  "energy-usage-graph": sources,
  "power-sources-graph": sources,
  "energy-solar-graph": combined,
  "energy-gas-graph": combined,
  "energy-water-graph": combined,
  "energy-sources-table": { ...combined, show_only_totals: flag },
  "energy-devices-graph": { expand_legend: flag, hide_compound_stats: flag },
  "energy-devices-detail-graph": { expand_legend: flag },
  "energy-sankey": sankey,
  "power-sankey": sankey,
  "water-sankey": sankey,
  "water-flow-sankey": sankey,
  "gas-sankey": sankey,
  "gas-flow-sankey": sankey,
};

export const energyLists: Options = {
  "energy-devices-graph": { modes: ["bar", "pie"] },
  "energy-sources-table": {
    types: ["grid", "solar", "battery", "home", "gas", "water"],
  },
};
