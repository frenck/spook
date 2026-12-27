type CardType = { title: string; description: string; docs?: string };

const energy = (title: string, description: string): CardType => ({
  title,
  description,
  docs: "/dashboards/energy/",
});

// Home Assistant frontend 20261125.5 card picker, plus the legacy shopping list.
const cards: Record<string, [string, string]> = {
  "alarm-panel": ["Alarm panel", "Arm or disarm an alarm control panel."],
  alert: ["Alert", "Highlight an entity that needs attention."],
  area: ["Area", "Show sensor readings and controls for one area."],
  button: ["Button", "Run an action or control an entity with a tap."],
  calendar: ["Calendar", "Show events from one or more calendars."],
  clock: ["Clock", "Show the time in a chosen time zone."],
  conditional: [
    "Conditional",
    "Show another card when its conditions are met.",
  ],
  date: ["Date", "Display the date in a chosen time zone."],
  distribution: ["Distribution", "Compare entity values in a segmented bar."],
  entities: [
    "Entities",
    "List entities with their states and controls in rows.",
  ],
  entity: ["Entity", "Display one entity’s state or an attribute."],
  "entity-filter": [
    "Entity filter",
    "Show only entities that match the selected conditions.",
  ],
  gauge: [
    "Gauge",
    "Show a numeric value on a dial with optional color ranges.",
  ],
  glance: ["Glance", "Show several entity icons and states in a compact grid."],
  grid: ["Grid", "Arrange cards in a fixed number of columns."],
  heading: [
    "Heading",
    "Introduce a group of cards with a title and optional badges.",
  ],
  "history-graph": ["History graph", "Plot recorded entity states over time."],
  "horizontal-stack": [
    "Horizontal stack",
    "Arrange cards side by side in one row.",
  ],
  humidifier: [
    "Humidifier",
    "Control a humidifier or dehumidifier and set its target humidity.",
  ],
  iframe: ["Webpage", "Embed a web page in the dashboard."],
  light: ["Light", "Switch a light on or off and adjust its brightness."],
  logbook: ["Activity", "Show recent activity for selected entities."],
  map: ["Map", "Locate tracked entities and zones on a map."],
  markdown: [
    "Markdown",
    "Display formatted text with optional Home Assistant templates.",
  ],
  "media-control": [
    "Media control",
    "Show what is playing and control a media player.",
  ],
  picture: ["Picture", "Display an image with optional tap and hold actions."],
  "picture-elements": [
    "Picture elements",
    "Position labels, icons and controls over an image.",
  ],
  "picture-entity": [
    "Picture entity",
    "Represent an entity with an image or camera feed.",
  ],
  "picture-glance": [
    "Picture glance",
    "Overlay entity controls on an image or camera feed.",
  ],
  "plant-status": [
    "Plant status",
    "Show a plant’s health and sensor readings.",
  ],
  sensor: [
    "Sensor",
    "Display a sensor reading with an optional history graph.",
  ],
  "shopping-list": [
    "Shopping list",
    "Manage the legacy shopping list. Use a to-do list for new cards.",
  ],
  shortcut: ["Shortcut", "Provide a shortcut to a dashboard, URL or action."],
  statistic: ["Statistic", "Display one statistic over a chosen period."],
  "statistics-graph": [
    "Statistics graph",
    "Chart aggregated statistics for one or more entities.",
  ],
  thermostat: [
    "Thermostat",
    "Set the target temperature and control a climate entity.",
  ],
  tile: ["Tile", "Show an entity’s state with optional feature controls."],
  "todo-list": ["To-do list", "View, add and complete items on a to-do list."],
  "vertical-stack": ["Vertical stack", "Arrange cards in one column."],
  "weather-forecast": [
    "Weather forecast",
    "Show current weather conditions and a forecast.",
  ],
};

export const cardTypes: Record<string, CardType> = {
  ...Object.fromEntries(
    Object.entries(cards).map(([id, [title, description]]) => [
      id,
      { title, description, docs: `/dashboards/${id}/` },
    ]),
  ),
  "timer-list": {
    title: "Timer list",
    description: "Display timers and their remaining time.",
  },
  "energy-date-selection": energy(
    "Energy date picker",
    "Select the period shown on energy cards.",
  ),
  "energy-compare": energy(
    "Energy comparison",
    "Show which periods are being compared and change comparison mode.",
  ),
  "energy-distribution": energy(
    "Energy distribution",
    "Show how energy moves between sources, storage and your home.",
  ),
  "energy-usage-graph": energy(
    "Energy usage graph",
    "Chart energy use by source over time.",
  ),
  "energy-solar-graph": energy(
    "Solar production graph",
    "Chart solar energy production over time.",
  ),
  "energy-gas-graph": energy(
    "Gas consumption graph",
    "Chart gas use over time.",
  ),
  "energy-water-graph": energy(
    "Water consumption graph",
    "Chart water use over time.",
  ),
  "power-sources-graph": energy(
    "Power sources graph",
    "Chart power supplied by each source over time.",
  ),
  "energy-sources-table": energy(
    "Energy sources table",
    "Compare energy totals and costs by source.",
  ),
  "energy-devices-graph": energy(
    "Device energy graph",
    "Rank devices by energy use.",
  ),
  "energy-devices-detail-graph": energy(
    "Detailed device energy graph",
    "Compare individual devices’ energy use over time.",
  ),
  "energy-sankey": energy(
    "Energy Sankey graph",
    "Trace energy from sources to devices over a period.",
  ),
  "power-sankey": energy(
    "Power flow Sankey graph",
    "Trace current power flow from sources to devices.",
  ),
  "water-sankey": energy(
    "Water Sankey graph",
    "Trace water consumption over a period.",
  ),
  "water-flow-sankey": energy(
    "Water flow Sankey graph",
    "Show current water flow rates.",
  ),
  "gas-sankey": energy(
    "Gas Sankey graph",
    "Trace gas consumption over a period.",
  ),
  "gas-flow-sankey": energy(
    "Gas flow Sankey graph",
    "Show current gas flow rates.",
  ),
  "energy-solar-consumed-gauge": energy(
    "Solar consumption gauge",
    "Show how much of your solar production you used at home.",
  ),
  "energy-self-sufficiency-gauge": energy(
    "Self-sufficiency gauge",
    "Show the share of energy use covered without the grid.",
  ),
  "energy-grid-neutrality-gauge": energy(
    "Grid neutrality gauge",
    "Compare energy drawn from and returned to the grid.",
  ),
  "energy-grid-balance": energy(
    "Grid energy balance",
    "Show net energy exchanged with the grid.",
  ),
  "energy-carbon-consumed-gauge": energy(
    "Non-fossil energy gauge",
    "Show the share of energy use supplied by non-fossil sources.",
  ),
};
