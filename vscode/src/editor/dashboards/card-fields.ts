import { displayFields } from "./display-fields.ts";
import { energyFields } from "./energy-fields.ts";
import { utilityFields } from "./utility-fields.ts";
// Home Assistant dashboard card documentation and frontend 20261125.5.
// Only card-level options belong here. Rows, badges and features have their own keys.
const title = "Show a title above the card.";
const theme = "Apply a Home Assistant theme to this card.";
const color = "Choose the color used for active entities.";
const footer = "Add a footer such as a graph or a picture.";
const tap_action = "Choose what happens when you tap the card.";
const actions = {
  tap_action,
  hold_action: "Choose what happens when you press and hold the card.",
  double_tap_action: "Choose what happens when you tap the card twice.",
};
const entity = {
  entity: "Choose the entity to display.",
  name: "Override the displayed entity name.",
  icon: "Override the entity icon.",
  color,
  ...actions,
};
const features = {
  features: "Add controls to the card.",
  features_position:
    "Place controls at the bottom or show the first control inline.",
};
const stack = {
  cards: "List the cards to display in order.",
  title,
};
const graph = {
  title,
  logarithmic_scale: "Use a logarithmic scale on the vertical axis.",
  min_y_axis: "Set the lower bound of the vertical axis.",
  max_y_axis: "Set the upper bound of the vertical axis.",
  fit_y_data: "Extend the axis bounds when values fall outside them.",
  expand_legend: "Show all legend items when the graph opens.",
};
const hours_to_show = "Choose how many hours of history to display.";
const named = { name: entity.name, theme };

const fields: Record<string, Record<string, string>> = {
  ...energyFields,
  ...displayFields,
  ...utilityFields,
  gauge: {
    entity: "Choose an entity with a numeric state or attribute.",
    ...named,
    attribute: "Display a numeric attribute instead of the state.",
    unit: "Override the displayed unit of measurement.",
    min: "Set the lowest value on the dial.",
    max: "Set the highest value on the dial.",
    needle: "Point to the value with a needle. Enable this for segments.",
    severity: "Set the thresholds for green, yellow and red.",
    segments:
      "Define colored ranges with optional labels for the needle gauge.",
    ...actions,
  },
  thermostat: {
    entity: "Choose a climate or water heater entity.",
    ...named,
    show_current_as_primary:
      "Emphasize the current temperature instead of the target.",
    features: "Add climate or water heater controls.",
  },
  light: {
    entity: "Choose a light to control.",
    ...named,
    icon: entity.icon,
    hold_action: actions.hold_action,
    double_tap_action: actions.double_tap_action,
  },
  sensor: {
    entity: "Choose a sensor, counter, number or input number.",
    ...named,
    icon: entity.icon,
    color: "Set the color of the icon and graph.",
    graph: "Choose line to plot history or none to hide the graph.",
    unit: "Override the displayed unit of measurement.",
    detail: "Use 1 for one point per hour or 2 for six points per hour.",
    hours_to_show,
    limits: "Set the minimum and maximum values of the vertical axis.",
  },
  "history-graph": {
    entities: "List one or more entities whose history you want to plot.",
    ...graph,
    hours_to_show,
    show_names: "Display entity names on the graph.",
    label_position: "Place timeline labels at the side or below the graph.",
  },
  "statistics-graph": {
    entities: "List one or more entities or external statistic IDs.",
    ...graph,
    days_to_show: "Choose how many days of statistics to display.",
    chart_type: "Choose a bar or line chart, optionally stacked.",
    stat_types:
      "Choose statistics such as min, mean, max, sum, state or change.",
    period: "Choose the time interval for each data point.",
    hide_legend: "Hide the chart legend.",
    energy_date_selection:
      "Follow the date range selected on an energy date picker.",
    collection_key:
      "Match this graph to an energy date picker with the same key.",
  },
  "weather-forecast": {
    entity: "Choose a weather entity.",
    ...named,
    show_current: "Show current weather conditions.",
    show_forecast: "Display the forecast.",
    forecast_type: "Choose daily, hourly or twice_daily forecasts.",
    secondary_info_attribute:
      "Choose the weather attribute shown below the temperature.",
    round_temperature: "Round temperatures to whole numbers.",
    ...actions,
  },
  "alarm-panel": {
    entity: "Choose an alarm control panel.",
    ...named,
    states: "List the arming modes to offer.",
  },
  "media-control": {
    entity: "Choose a media player to control.",
    ...named,
  },
  tile: {
    ...entity,
    show_entity_picture:
      "Use the entity picture in place of its icon when available.",
    vertical: "Place the icon above the name and state.",
    hide_state: "Hide the entity state.",
    state_content:
      "Show the state, timestamps or selected attributes below the name.",
    time_format: "Choose how to display timestamps in the state content.",
    icon_tap_action: "Choose what happens when you tap the icon.",
    icon_hold_action: "Choose what happens when you press and hold the icon.",
    icon_double_tap_action: "Choose what happens when you tap the icon twice.",
    ...features,
  },
  button: {
    ...entity,
    show_name: "Display the button name.",
    show_icon: "Display an icon on the button.",
    show_state: "Display the entity state.",
    icon_height: "Set the icon height, for example 40px.",
    theme,
  },
  entity: {
    ...entity,
    attribute: "Display an attribute instead of the entity state.",
    unit: "Override the displayed unit of measurement.",
    state_color: "Color the icon when the entity is active.",
    footer,
    theme,
  },
  entities: {
    entities: "List entity IDs or row configurations.",
    title,
    icon: "Show an icon beside the title.",
    show_header_toggle:
      "Show a switch in the header to control the entities together.",
    color,
    header: "Add a header such as a picture or a graph.",
    footer,
    theme,
  },
  markdown: {
    content: "Write Markdown text with optional Home Assistant templates.",
    title,
    card_size: "Set the estimated card height for the masonry layout.",
    entity_id: "Choose which entities trigger template updates.",
    show_empty: "Keep the card visible when its rendered content is empty.",
    text_only: "Remove the title, border, background and padding.",
    theme,
    ...actions,
  },
  conditional: {
    conditions: "List the conditions that must all pass to display the card.",
    card: "Configure the single card to display when the conditions pass.",
  },
  "horizontal-stack": stack,
  "vertical-stack": stack,
  grid: {
    ...stack,
    square: "Make each grid cell square.",
    columns: "Set the number of cards per row.",
  },
  heading: {
    heading: "Set the heading text.",
    heading_style: "Choose title or subtitle styling.",
    icon: "Show an icon before the heading.",
    badges: "Place compact badges alongside the heading.",
    tap_action,
  },
  area: {
    area: "Choose the area by its ID.",
    color,
    display_type: "Choose compact, icon, picture or camera layout.",
    camera_view: "Choose auto or live for the camera feed.",
    aspect_ratio: "Set the proportions of the area image.",
    tap_action,
    image_tap_action: "Choose what happens when you tap the area image.",
    alert_classes: "Choose the binary sensor device classes that show alerts.",
    sensor_classes: "Choose the sensor device classes to summarize.",
    exclude_entities: "List entities to leave out of the area card.",
    ...features,
  },
  picture: {
    image: "Set the image URL.",
    image_entity: "Use an image or person entity as the picture source.",
    alt_text: "Describe the picture for screen readers.",
    theme,
    ...actions,
  },
  iframe: {
    url: "Set the address of the page to embed.",
    title,
    aspect_ratio: "Set the embedded page height relative to its width.",
    allow: "Specify which browser features the embedded page can use.",
    allow_open_top_navigation:
      "Allow links in the frame to navigate the top-level page after a user action.",
    disable_sandbox:
      "Remove browser sandbox restrictions. Only use this for trusted pages.",
    hide_background: "Remove the card background, border and shadow.",
  },
};

export function cardFields(type: string): Record<string, string> {
  if (!Object.hasOwn(fields, type)) return {};
  return {
    type: "Choose the dashboard card type.",
    ...fields[type],
    visibility: "List conditions that control when this card is shown.",
    grid_options: "Set the card size in a sections view.",
    view_layout: "Set the card position in a sidebar view.",
  };
}
