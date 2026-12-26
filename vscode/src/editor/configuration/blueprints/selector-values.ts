import filters from "../authoring/entity-filters.json" with { type: "json" };
import { selectorHelp } from "./selector-help.ts";

// Direct configuration options from Home Assistant's helpers/selector.py.
// Selector output values and options populated from a home do not belong here.
const flags = new Set([
  "read_only",
  "multiple",
  "reorder",
  "no_sort",
  "enable_day",
  "enable_second",
  "enable_millisecond",
  "allow_negative",
  "native_name",
  "radius",
  "image_upload",
  "custom_value",
  "sort",
  "primary_entities_only",
  "multiline",
  "include_default",
  "required",
]);

const literals: Record<string, string[]> = {
  "automation_behavior.mode": ["trigger", "condition"],
  "color_temp.unit": ["kelvin", "mired"],
  "device_class.domain": [
    "binary_sensor",
    "button",
    "cover",
    "event",
    "humidifier",
    "infrared",
    "media_player",
    "number",
    "sensor",
    "switch",
    "update",
    "valve",
  ],
  "duration.mode": ["positive", "signed", "offset"],
  "number.mode": ["box", "slider"],
  "number.step": ["any"],
  "numeric_threshold.mode": ["crossed", "changed", "is"],
  "qr_code.error_correction_level": ["low", "medium", "quartile", "high"],
  "select.mode": ["list", "dropdown"],
  "text.type": [
    "color",
    "date",
    "datetime-local",
    "email",
    "month",
    "number",
    "password",
    "search",
    "tel",
    "text",
    "time",
    "url",
    "week",
  ],
};

export function selectorValues(selector: string, option: string): string[] {
  if (!selectorHelp(selector).some(({ name }) => name === option)) return [];
  if (flags.has(option)) return ["true", "false"];
  return [...(literals[selector + "." + option] ?? [])];
}

const deviceClasses: Record<string, string[]> = filters.device_classes;

// Names worth suggesting. Integrations can add their own, so unlike the fixed
// choices above, a name that is missing here is not a mistake.
export function suggestedValues(
  selector: string,
  option: string,
  domains: string[] = [],
): string[] {
  if (option === "state_classes") return filters.state_classes;
  if (option === "device_classes") return deviceClasses.sensor;
  if (
    !["entity", "entity filter", "entity and device filter"].includes(selector)
  )
    return [];
  if (option === "domain") return filters.domains;
  if (option !== "device_class") return [];

  const known = domains.length ? domains : Object.keys(deviceClasses);
  return [
    ...new Set(
      known.flatMap((domain) =>
        Object.hasOwn(deviceClasses, domain) ? deviceClasses[domain] : [],
      ),
    ),
  ].sort();
}

export function offersValues(selector: string | undefined, option: string) {
  return (
    !!selector &&
    (selectorValues(selector, option).length > 0 ||
      suggestedValues(selector, option).length > 0)
  );
}
