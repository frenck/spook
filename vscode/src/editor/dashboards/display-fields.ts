// Home Assistant dashboard documentation and frontend 20261125.5.
// These are direct card settings, excluding options on rows and elements.
const title = "Show a title above the card.";
const theme = "Apply a Home Assistant theme to this card.";
const name = "Override the displayed entity name.";
const entities = "List entity IDs or individual entity configurations.";
const aspect_ratio =
  "Set the display proportions with a ratio such as 16:9 or a height percentage.";
const image_entity = "Use an image or person entity as the picture source.";
const background = {
  image: "Set an image URL or a media-source:// address.",
  camera_image: "Use a camera entity as the picture source.",
  camera_view: "Choose live to stream video from a supported camera.",
  state_image: "Map states of the selected entity to image URLs.",
  state_filter: "Apply CSS filters according to the entity state.",
  aspect_ratio,
  theme,
};
const picture = {
  ...background,
  fit_mode:
    "Choose cover to crop, contain to fit, or fill to stretch the image.",
  show_state: "Show the entity state in the footer.",
  tap_action: "Choose what happens when you tap the picture.",
  hold_action: "Choose what happens when you press and hold the picture.",
  double_tap_action: "Choose what happens when you tap the picture twice.",
};
const stateSource =
  "Choose the entity whose state controls state_image and state_filter.";

export const displayFields: Record<string, Record<string, string>> = {
  "entity-filter": {
    entities,
    conditions:
      "List conditions to check for each entity. Filters can also be set on individual rows.",
    state_filter: "List legacy state filters. Use conditions for new filters.",
    card: "Configure the card that displays the matching entities.",
    show_empty: "Keep the card visible when no entities match.",
  },
  glance: {
    entities,
    title,
    show_name: "Show each entity’s name.",
    show_icon: "Show each entity’s icon.",
    show_state: "Show each entity’s state.",
    theme,
    columns: "Set the column count or omit it for automatic layout.",
    color: "Choose an active icon color or use none to disable coloring.",
  },
  humidifier: {
    entity: "Choose a humidifier entity to control.",
    name,
    theme,
    show_current_as_primary:
      "Emphasize current humidity and show the target as secondary information.",
    features: "Add controls supported by the humidifier.",
  },
  logbook: {
    target:
      "Choose entities, devices, areas, floors or labels whose activity to show.",
    title,
    hours_to_show: "Show at least one hour of recent activity.",
    theme,
    state_filter: "Limit activity to changes into the listed states.",
    name_detail:
      "Choose auto, none, entity, device or area to control the context shown with each name.",
  },
  map: {
    entities: "List the entities to show on the map.",
    geo_location_sources:
      "List geolocation sources or include all to show every source.",
    show_all:
      "Show every entity with a location. Omit entities and geo_location_sources when enabled.",
    auto_fit: "Follow moving entities by adjusting the map center and zoom.",
    fit_zones: "Keep listed zones in view when fitting the map.",
    show_zone_radius: "Draw all zone circles in a panel view.",
    title,
    aspect_ratio,
    default_zoom:
      "Set the opening zoom level and the maximum zoom for automatic fitting.",
    scale_ruler: "Show a distance scale on the map.",
    theme_mode: "Choose light, dark or auto to follow the current theme.",
    map_style:
      "Choose a map style such as natural or muted, or configure a custom style.",
    hours_to_show: "Draw each entity’s location history for this many hours.",
    cluster: "Group nearby markers into one bubble.",
    conditions: "Show only entities that match these conditions.",
  },
  "picture-elements": {
    elements: "List elements to position over the background image.",
    title,
    image_entity,
    entity: stateSource,
    ...background,
    dark_mode_image:
      "Use an alternate image in dark mode when no state image applies.",
    dark_mode_filter: "Apply a CSS filter to the image in dark mode.",
  },
  "picture-entity": {
    entity:
      "Choose the entity to display. Camera, image and person entities supply their own picture.",
    name,
    show_name: "Show the entity name in the footer.",
    show_entity_picture: "Use the entity_picture attribute as the image.",
    ...picture,
  },
  "picture-glance": {
    entities,
    title,
    image_entity,
    entity: stateSource,
    ...picture,
  },
  "plant-status": {
    entity: "Choose a plant entity to display its measurements and status.",
    name,
    theme,
  },
  statistic: {
    entity: "Choose a sensor with statistics or an external statistic ID.",
    stat_type: "Choose min, max, mean or change for the selected period.",
    period:
      "Set the calculation period or use energy_date_selection to follow the energy date picker.",
    name,
    icon: "Override the icon beside the statistic.",
    unit: "Override the displayed unit of measurement.",
    theme,
    footer: "Add a footer such as a graph or picture.",
    collection_key:
      "Link this statistic to a specific energy date picker when using energy_date_selection.",
  },
};
