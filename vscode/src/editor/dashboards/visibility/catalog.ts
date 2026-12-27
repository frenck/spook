// Dashboard visibility is evaluated in the frontend. Its time, user and
// layout checks have different fields from automation conditions.
export const conditionTypes: Record<string, string> = {
  state: "Match an entity state or one of its attributes.",
  numeric_state: "Compare a numeric state or attribute with one or two limits.",
  screen: "Match the screen displaying the dashboard using a CSS media query.",
  user: "Show this item to selected Home Assistant users. Visibility does not restrict access.",
  time: "Match the time or day of the week in the viewer’s configured time zone.",
  location: "Check the location of the person linked to the signed-in user.",
  view_columns: "Check how many columns the current view can display.",
  and: "Match when all nested conditions pass.",
  or: "Match when at least one nested condition passes.",
  not: "Invert the result of the nested conditions.",
};

const entity = {
  entity: "Entity ID to check, such as light.hallway.",
  attribute: "Read this attribute instead of the entity’s state.",
};

const fields: Record<string, Record<string, string>> = {
  state: {
    ...entity,
    state:
      'Match one state or any state in a list. Quote values such as "on" and "off".',
    state_not:
      "Exclude one state or a list of states. Use this instead of state.",
  },
  numeric_state: {
    ...entity,
    above:
      "Require a value strictly greater than this number or another entity’s numeric state.",
    below:
      "Require a value strictly less than this number or another entity’s numeric state.",
  },
  screen: {
    media_query:
      'CSS media query for the current browser, for example "(min-width: 768px)".',
  },
  user: {
    users: "List the Home Assistant user IDs that should see this item.",
  },
  time: {
    after:
      'Start the time window at a time such as "08:00". A window can cross midnight.',
    before:
      'End the time window at a time such as "17:00". Use a different time from after.',
    weekdays:
      "List the days to match using mon, tue, wed, thu, fri, sat or sun.",
  },
  location: {
    target: "Choose zones to match, such as zone.home under entity_id.",
    match_mode:
      "Use any_zone to match any occupied zone or active_zone to match only the person’s active zone.",
    away: "Also match when the person’s state is not_home.",
  },
  view_columns: {
    min: "Require at least this many available columns.",
    max: "Allow at most this many available columns.",
  },
  and: { conditions: "List the nested conditions that must all pass." },
  or: { conditions: "List alternatives. At least one must pass." },
  not: {
    conditions:
      "List the conditions to invert. To reverse a single test, place it here as the only item.",
  },
};

export function conditionFields(
  type: string | undefined,
): Record<string, string> {
  // A dashboard state check can omit its condition key.
  const key = type ?? "state";
  return {
    condition: "Choose a dashboard visibility condition.",
    ...(Object.hasOwn(fields, key) ? fields[key] : {}),
  };
}

const weekdays = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

export function visibilityChoices(slot: {
  kind: string;
  condition?: string;
  field?: string;
}): Record<string, string> {
  if (slot.kind === "type") return conditionTypes;
  if (slot.kind === "key") return conditionFields(slot.condition);
  if (slot.kind !== "option") return {};
  switch (slot.field) {
    case "weekdays":
      return weekdays;
    case "match_mode":
      return {
        any_zone: "Match any selected zone that contains the person.",
        active_zone:
          "Match only the zone reported as the person’s current state.",
      };
    case "away":
      return {
        true: "Also match when the person is away (not_home).",
        false: "Match only the selected zones.",
      };
    default:
      return {};
  }
}
