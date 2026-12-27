// Home Assistant frontend 20261125.5 uses top-level analog clock options.
const title = "Show a title above the card.";
const theme = "Apply a Home Assistant theme to this card.";
const actions = {
  tap_action: "Choose what happens when you tap the card.",
  hold_action: "Choose what happens when you press and hold the card.",
  double_tap_action: "Choose what happens when you tap the card twice.",
};
const date = {
  title,
  time_zone: "Choose the time zone used to determine the local date and time.",
  no_background: "Remove the card background and border.",
  date_format: "Choose which parts of the date to show and in what order.",
};
const list = {
  title,
  theme,
  hide_completed: "Hide completed items.",
  hide_create: "Hide the control for adding items.",
  hide_section_headers: "Hide the headings above groups of items.",
  display_order: "Choose how to sort items in the list.",
  item_tap_action: "Edit an item or toggle its completion when tapped.",
  due_date_period: "Filter items by a period relative to today.",
};

export const utilityFields: Record<string, Record<string, string>> = {
  alert: {
    entity: "Choose an alarm control panel, binary sensor, cover or lock.",
    name: "Override the displayed entity name.",
    icon: "Override the entity icon.",
    alert_color: "Choose the background color while the alert is active.",
    clear_color: "Choose the background color when the alert is clear.",
    pulse: "Animate the background while the alert is active.",
    hide_state: "Hide the entity state.",
    vertical: "Show the icon above the name and state.",
    ...actions,
  },
  calendar: {
    title,
    theme,
    entities: "List the calendar entities whose events to show.",
    initial_view: "Start with a month, a day or a list of the week's events.",
    show_add_event: "Show the button for adding events.",
    add_event_style: "Choose where to place the add event button.",
    add_event_size: "Set the size of the add event button.",
  },
  clock: {
    ...date,
    clock_style: "Choose a digital or analog clock.",
    clock_size: "Choose a small, medium or large clock.",
    time_format: "Choose a 12-hour or 24-hour time display.",
    show_seconds: "Show seconds on the clock.",
    border: "Show a border around the analog clock face.",
    ticks: "Choose how often tick marks appear around the clock face.",
    seconds_motion: "Make the second hand sweep continuously or tick.",
    face_style: "Choose markers, upright numbers or Roman numerals.",
  },
  date: {
    ...date,
    date_size: "Choose a small, medium or large date display.",
  },
  distribution: {
    title,
    entities:
      "List numeric entities to compare, optionally with names and colors.",
    expand_legend: "Show all legend items when the card opens.",
  },
  "shopping-list": { ...list },
  shortcut: {
    label: "Set the shortcut label.",
    description: "Show additional text below the label.",
    icon: "Choose the shortcut icon.",
    color: "Set the shortcut color.",
    vertical: "Show the icon above the label.",
    ...actions,
  },
  "todo-list": {
    entity: "Choose the to-do list entity to display.",
    ...list,
  },
  "timer-list": {
    entity: "Choose the timer list entity to display.",
    title,
    theme,
    hide_create: "Hide the control for adding timers.",
  },
};
