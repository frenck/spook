// Literal card settings from the Home Assistant dashboard documentation and
// frontend 20261125.5. List and mapping forms are authored separately.
const toggle = [true, false] as const;
const size = ["small", "medium", "large"];
const date = {
  no_background: toggle,
  date_format: ["short", "medium", "long", "full", "iso"],
};
const list = {
  hide_completed: toggle,
  hide_create: toggle,
  hide_section_headers: toggle,
  display_order: [
    "none",
    "alpha_asc",
    "alpha_desc",
    "duedate_asc",
    "duedate_desc",
  ],
  item_tap_action: ["edit", "toggle"],
};
const camera_view = ["auto", "live"];
const picture = {
  camera_view,
  fit_mode: ["cover", "contain", "fill"],
  show_state: toggle,
};

export const displayOptions: Record<
  string,
  Record<string, readonly (string | boolean)[]>
> = {
  alert: { pulse: toggle, hide_state: toggle, vertical: toggle },
  calendar: {
    initial_view: ["dayGridMonth", "dayGridDay", "listWeek"],
    show_add_event: toggle,
    add_event_style: ["below", "on_top", "header"],
    add_event_size: size,
  },
  clock: {
    ...date,
    clock_style: ["digital", "analog"],
    clock_size: size,
    time_format: ["12", "24", "language", "system"],
    show_seconds: toggle,
    border: toggle,
    ticks: ["none", "quarter", "hour", "minute"],
    seconds_motion: ["continuous", "tick"],
    face_style: ["markers", "numbers_upright", "roman"],
  },
  date: { ...date, date_size: size },
  distribution: { expand_legend: toggle },
  "shopping-list": list,
  shortcut: { vertical: toggle },
  "todo-list": list,
  "timer-list": { hide_create: toggle },
  "entity-filter": { show_empty: toggle },
  glance: { show_name: toggle, show_icon: toggle, show_state: toggle },
  humidifier: { show_current_as_primary: toggle },
  logbook: { name_detail: ["auto", "none", "entity", "device", "area"] },
  map: {
    show_all: toggle,
    auto_fit: toggle,
    fit_zones: toggle,
    show_zone_radius: toggle,
    scale_ruler: toggle,
    theme_mode: ["auto", "light", "dark"],
    map_style: ["default", "colorful", "natural", "muted", "gray", "toner"],
    cluster: toggle,
  },
  "picture-elements": { camera_view },
  "picture-entity": {
    ...picture,
    show_name: toggle,
    show_entity_picture: toggle,
  },
  "picture-glance": picture,
  statistic: {
    stat_type: ["min", "max", "mean", "change"],
    period: ["energy_date_selection"],
  },
};
