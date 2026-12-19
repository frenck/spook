import { display } from "../explore/inspection/attributes.ts";
import type { Leaf } from "../explore/tree/inventory.ts";

export function reading(leaf: Leaf) {
  if (leaf.disabled) return "Disabled";
  const state = leaf.entity;
  if (!state) return "No current state";
  if (state.state === "unavailable" || state.state === "unknown")
    return state.state;
  return display(
    [state.state || "(empty)", state.unit].filter(Boolean).join(" "),
    60,
  );
}

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "short",
  timeStyle: "short",
});

export function watchReading(leaf: Leaf, now = Date.now()): string {
  const domain = leaf.id.split(".")[0];
  if (domain !== "automation" && domain !== "script") return reading(leaf);
  if (leaf.disabled) return "Disabled in registry";
  const entity = leaf.entity;
  if (!entity) return reading(leaf);
  if (entity.state === "unavailable") return "Unavailable";
  if (entity.state === "unknown") return "Unknown";
  if (entity.state !== "on" && entity.state !== "off") return reading(leaf);

  const active = entity.state === "on";
  const status =
    domain === "automation"
      ? active
        ? "Enabled"
        : "Disabled"
      : active
        ? "Running"
        : "Idle";
  const sample = entity.reading;
  if (sample?.domain !== domain || !sample.triggered) return status;
  const time = Date.parse(sample.triggered);
  return time <= now
    ? status + " · Last triggered " + dateTime.format(time)
    : status;
}
