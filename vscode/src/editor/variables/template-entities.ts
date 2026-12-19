import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import { rows } from "../completion/action-position.ts";
import { platforms } from "../configuration/authoring/template-keys.ts";
import type { ConfigurationDocument } from "../configuration/sections.ts";
import { templateBlocks } from "../configuration/template-flows.ts";
import type { Variable } from "./variable-scope.ts";

// Only fields rendered as templates get entity scope. In particular a
// script under turn_on and a literal unique_id are unrelated.
const common = new Set([
  "name",
  "availability",
  "icon",
  "picture",
  "attributes",
]);
const properties: Record<string, string> = {
  alarm_control_panel: "state",
  binary_sensor: "state delay_on delay_off auto_off",
  climate:
    "current_humidity current_temperature fan_mode fan_modes hvac_action hvac_mode hvac_modes preset_mode preset_modes swing_mode swing_modes swing_horizontal_mode swing_horizontal_modes target_humidity target_temperature target_temperature_high target_temperature_low",
  cover:
    "state position tilt open_tilt_position closed_tilt_positions tilt_start_angle tilt_end_angle",
  device_tracker: "in_zones latitude longitude location_accuracy",
  event: "event_type event_types",
  fan: "state direction oscillating percentage preset_mode",
  image: "url",
  light:
    "state effect_list effect hs level max_kelvin max_mireds min_kelvin min_mireds rgb rgbw rgbww supports_transition temperature temperature_kelvin xy",
  lock: "state code_format",
  media_player:
    "state is_volume_muted media_duration media_position media_track repeat shuffle sound_mode sound_mode_list source source_list volume_level app_id app_name media_album_artist media_album_name media_artist media_channel media_content_id media_content_type media_episode media_image_url media_playlist media_season media_series_title media_title",
  number: "state min max step",
  select: "state options",
  sensor: "state last_reset",
  switch: "state",
  update:
    "in_progress installed_version latest_version release_summary release_url title update_percentage",
  vacuum: "state fan_speed segments",
  water_heater:
    "away_mode current_temperature operation_list operation_mode target_temperature",
  weather:
    "apparent_temperature attribution cloud_coverage condition dew_point forecast_daily forecast_hourly forecast_twice_daily humidity ozone pressure temperature uv_index visibility wind_bearing wind_gust_speed wind_speed",
};

function scalarAt(node: unknown, offset: number) {
  return (
    isScalar(node) &&
    !node.tag &&
    typeof node.value === "string" &&
    node.range &&
    node.range[0] <= offset &&
    offset <= node.range[1]
  );
}

function scope(block: YAMLMap, entity: YAMLMap, field: string, offset: number) {
  const names = new Map<string, Variable>();
  function builtin(name: string, detail: string) {
    names.set(name, { name, detail });
  }

  function declare(key: unknown, detail: string) {
    if (
      !isScalar(key) ||
      key.tag ||
      !key.range ||
      typeof key.value !== "string" ||
      !/^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(key.value)
    )
      return;
    const [start, end] = key.range;
    names.set(key.value, {
      name: key.value,
      detail,
      definition: { start, end },
    });
  }

  function bind(node: unknown, detail: string, until?: number) {
    if (!isMap(node) || node.tag) return;
    for (const { key, value } of node.items) {
      if (until !== undefined && scalarAt(value, until)) break;
      declare(key, detail);
    }
  }

  const triggers = block.get("triggers", true) ?? block.get("trigger", true);
  if (triggers) {
    bind(block.get("trigger_variables", true), "Trigger variable");
    bind(block.get("variables", true), "Template block variable");

    // Trigger data takes precedence over block variables. Different
    // triggers can supply different variables, so require a single source.
    const source =
      isSeq(triggers) && !triggers.tag && triggers.items.length === 1
        ? triggers.items[0]
        : triggers;
    if (isMap(source) && !source.tag && source.get("enabled") !== false)
      bind(source.get("variables", true), "Trigger variable");
    builtin("trigger", "Template trigger");
    const actions = block.get("actions", true) ?? block.get("action", true);
    if (actions) builtin("context", "Run context");
    for (const step of rows(actions)) {
      if (step.tag || step.get("enabled") === false) continue;
      bind(step.get("variables", true), "Sequence variable");
      if (step.has("action") || step.has("service"))
        declare(step.get("response_variable", true), "Action response");
      if (step.has("wait_for_trigger") || step.has("wait_template"))
        builtin("wait", "Wait result");
    }
    // TriggerEntity adds this after rendering its own variables.
    if (field !== "variables" && !names.has("this"))
      builtin("this", "Current template entity");
    bind(
      entity.get("variables", true),
      "Template entity variable",
      field === "variables" ? offset : undefined,
    );
    if (field === "attributes")
      bind(entity.get("attributes", true), "Template attribute", offset);
  } else {
    // Home Assistant merges the two mappings before rendering state-based
    // entities. Replacing a key preserves its original insertion position.
    const merged = new Map<
      string,
      { key: unknown; value: unknown; detail: string }
    >();
    for (const [owner, detail] of [
      [block, "Template block variable"],
      [entity, "Template entity variable"],
    ] as const) {
      const variables = owner.get("variables", true);
      if (!isMap(variables)) continue;
      for (const { key, value } of variables.items)
        if (isScalar(key) && typeof key.value === "string")
          merged.set(key.value, { key, value, detail });
    }
    for (const { key, value, detail } of merged.values()) {
      if (field === "variables" && scalarAt(value, offset)) break;
      declare(key, detail);
    }
    builtin("this", "Current template entity");
  }
  return [...names.values()];
}

export function templateEntityScope(
  doc: ConfigurationDocument,
  area: string | undefined,
  offset: number,
): { variables: Variable[]; block: YAMLMap } | undefined {
  for (const block of templateBlocks(doc, area)) {
    if (!block.range || offset < block.range[0] || offset > block.range[1])
      continue;
    for (const platform of platforms) {
      const group = block.get(platform, true);
      if (isSeq(group) && group.tag) continue;
      for (const entity of rows(group)) {
        if (
          entity.tag ||
          !entity.range ||
          offset < entity.range[0] ||
          offset > entity.range[1]
        )
          continue;
        for (const { key, value } of entity.items) {
          if (!isScalar(key) || key.tag || typeof key.value !== "string")
            continue;
          const field = key.value;
          if (
            (field === "attributes" || field === "variables") &&
            isMap(value) &&
            !value.tag
          ) {
            if (value.items.some((pair) => scalarAt(pair.value, offset)))
              return { block, variables: scope(block, entity, field, offset) };
          } else if (
            scalarAt(value, offset) &&
            (common.has(field) ||
              properties[platform]?.split(" ").includes(field))
          )
            return { block, variables: scope(block, entity, field, offset) };
        }
      }
    }
  }
}

export function templateEntityVariables(
  doc: ConfigurationDocument,
  area: string | undefined,
  offset: number,
): Variable[] | undefined {
  return templateEntityScope(doc, area, offset)?.variables;
}
