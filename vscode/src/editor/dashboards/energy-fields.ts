// Home Assistant energy card documentation and frontend 20261125.5.
const collection = {
  collection_key:
    "Share a date selection across energy cards. Custom keys must start with energy_.",
};
const titled = {
  ...collection,
  title: "Show a title above the energy data.",
};
const expand_legend = "Show all legend items when the graph opens.";
const combined = {
  ...titled,
  combine_sources:
    "Combine sources of the same type instead of showing them separately.",
};
const sources = {
  ...combined,
  show_legend: "Show a legend identifying the sources.",
  expand_legend,
};
const devices = {
  ...titled,
  max_devices: "Limit the number of devices shown on the graph.",
  expand_legend,
};
const sankey = {
  ...combined,
  layout: "Set the flow direction to horizontal, vertical or auto.",
  group_by_area: "Group devices by area.",
  group_by_floor: "Group devices by floor.",
  max_devices: "Limit devices per source and combine the rest into Other.",
  show_values: "Display the numeric value at each node.",
};

export const energyFields: Record<string, Record<string, string>> = {
  "energy-date-selection": {
    ...collection,
    vertical_opening_direction:
      "Open the date picker up, down or automatically based on screen size.",
    opening_direction:
      "Choose left, right, center or auto for the date picker.",
    disable_compare: "Disable comparisons between date ranges.",
    show_combine_sources: "Show the option to combine sources.",
  },
  "energy-compare": collection,
  "energy-distribution": {
    ...titled,
    link_dashboard: "Include a link to the energy dashboard.",
  },
  "energy-usage-graph": sources,
  "energy-solar-graph": combined,
  "energy-gas-graph": combined,
  "energy-water-graph": combined,
  "power-sources-graph": sources,
  "energy-sources-table": {
    ...combined,
    types:
      "Choose which sources to show from grid, solar, battery, home, gas and water.",
    show_only_totals: "Show only the totals for each resource.",
  },
  "energy-devices-graph": {
    ...devices,
    modes:
      "List available chart modes in order of preference, using bar or pie.",
    hide_compound_stats:
      "Hide upstream devices such as breakers that include other devices.",
  },
  "energy-devices-detail-graph": devices,
  "energy-sankey": sankey,
  "power-sankey": sankey,
  "water-sankey": sankey,
  "water-flow-sankey": sankey,
  "gas-sankey": sankey,
  "gas-flow-sankey": sankey,
  "energy-solar-consumed-gauge": collection,
  "energy-self-sufficiency-gauge": collection,
  "energy-grid-neutrality-gauge": collection,
  "energy-grid-balance": titled,
  "energy-carbon-consumed-gauge": collection,
};
