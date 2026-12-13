/**
 * The repairs of Spook on the website, one test per shot, from the broken
 * home (broken-home.ts). The ones the small home has anyway are in
 * shots.spec.ts.
 */
import { repair } from "./builders";
import { readBrokenState } from "./broken-home";
import { takeShots, type Shot } from "./shot";

/** Repairs about one thing, by what is wrong with it. */
function repairsOf(
  about: string,
  subject: string,
  wrong: Record<string, string>,
): Shot[] {
  return Object.entries(wrong).map(([name, key]) =>
    repair(`${about}-${name}`, `${about}_${key}`, subject),
  );
}

const automations: Shot[] = [
  ...repairsOf("automation", "broken.winter_evening", {
    "unknown-attributes": "unknown_attribute_references",
    "unknown-states": "unknown_state_references",
    "unknown-integration-entries": "unknown_config_entry_references",
    "unknown-actions": "unknown_service_references",
    "unknown-icons": "unknown_icons",
    "unknown-floors": "unknown_floor_references",
    "unknown-labels": "unknown_label_references",
    "unknown-trigger-ids": "unknown_trigger_id_references",
    "never-true-templates": "never_true_templates",
    "unknown-template-functions": "unknown_template_functions",
    "unknown-template-variables": "unknown_template_variables",
    "limited-templates": "limited_template_functions",
    "state-used-as-number": "state_used_as_number",
    "state-compared-with-number": "state_compared_with_number",
    "wrong-domain": "wrong_domain_targets",
    "unknown-users": "unknown_user_references",
  }),
  ...repairsOf("automation", "broken.old_alarm", {
    "unknown-conditions": "unknown_condition_references",
  }),
  ...repairsOf("automation", "broken.old_doorbell", {
    "unknown-triggers": "unknown_trigger_references",
  }),
];

const dashboards: Shot[] = [
  ...(
    [
      ["unknown-areas", "unknown_area_references"],
      ["unknown-devices", "unknown_device_references"],
      ["unknown-floors", "unknown_floor_references"],
      ["unknown-labels", "unknown_label_references"],
      ["unknown-attributes", "unknown_attribute_references"],
      ["unknown-states", "unknown_state_references"],
      ["unknown-actions", "unknown_service_references"],
      ["unknown-views", "unknown_view_references"],
      ["unknown-icons", "unknown_icons"],
      ["unknown-users", "unknown_user_references"],
      ["unknown-themes", "unknown_theme_references"],
    ] as const
  ).map(([name, key]) =>
    repair(`dashboard-${name}`, `lovelace_${key}`, "dashboard.overview"),
  ),
  repair("dashboard-missing-resources", "lovelace_missing_resources"),
  repair("public-www-files", "lovelace_public_www_files"),
];

// The helpers, each on the page of its own integration.
const helpers: Shot[] = [
  repair(
    "utility-meter-unknown-source",
    "unknown_helper_source_references",
    "broken.utility_meter",
  ),
  repair(
    "integration-unknown-source",
    "unknown_helper_source_references",
    "broken.integration",
  ),
  repair(
    "trend-unknown-source",
    "unknown_helper_source_references",
    "broken.trend",
  ),
  repair("group-unknown-source", "group_unknown_members", "broken.group"),
  repair(
    "switch-as-x-unknown-source",
    "unknown_helper_source_references",
    "broken.switch_as_x",
  ),
  repair(
    "min-max-unknown-sources",
    "min_max_unknown_sources",
    "broken.min_max",
  ),
  repair(
    "yaml-helper-unknown-sources",
    "unknown_yaml_helper_sources",
    "broken.average",
  ),
  repair(
    "template-unknown-entities",
    "template_unknown_entity_references_yaml",
    "broken.laundry",
  ),
];

const others: Shot[] = [
  // Spook's hello to somebody new, which this home gets on its first day.
  repair("welcome", "welcome"),
  repair(
    "alert-unknown-entity",
    "alert_unknown_entity_references",
    "broken.freezer_door",
  ),
  repair(
    "alert-unknown-notifiers",
    "alert_unknown_notifiers",
    "broken.freezer_door",
  ),
  repair("assist-unknown-engines", "unknown_engines", "broken.pipeline"),
  repair("spook-tools-not-selected", "spook_tools_not_selected"),
  repair("energy-unknown-solar-forecasts", "energy_unknown_solar_forecasts"),
  repair(
    "homekit-unknown-entities",
    "homekit_unknown_entity_references_yaml",
    // Home Assistant adds the port of the bridge to its name.
    (name) => `${name("broken.homekit")}:21099`,
  ),
  repair(
    "notify-unknown-members",
    "notify_unknown_group_members",
    // Spook calls it by its action, which has the same name in any language.
    () => "notify.phones",
  ),
  repair(
    "proximity-unknown-zone",
    "proximity_unknown_zone",
    () => "zone.office",
  ),
  repair(
    "proximity-unknown-tracked",
    "proximity_unknown_tracked_entities",
    "broken.office",
  ),
  repair(
    "proximity-unknown-ignored-zones",
    "proximity_unknown_ignored_zones",
    "broken.office",
  ),
  repair("unknown-customized-entities", "unknown_customized_entities"),
  repair(
    "unused-custom-integration",
    "unused_custom_integrations_by_hand",
    () => "Old Weather Station",
  ),
];

takeShots(
  [...automations, ...dashboards, ...helpers, ...others],
  () => readBrokenState().tokens,
);
