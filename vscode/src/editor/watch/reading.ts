import { locale, t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { Leaf } from "../explore/tree/inventory.ts";

export function reading(leaf: Leaf) {
  if (leaf.disabled) return t("Disabled");
  const state = leaf.entity;
  if (!state) return t("No current state");
  if (state.state === "unavailable" || state.state === "unknown")
    return state.state;
  return display(
    [state.state || t("(empty)"), state.unit].filter(Boolean).join(" "),
    60,
  );
}

// The clock of the home can run a little ahead of this one.
const clockDifference = 5 * 60_000;

let dateTime: Intl.DateTimeFormat | undefined;

export function watchReading(leaf: Leaf, now = Date.now()): string {
  const domain = leaf.id.split(".")[0];
  if (domain !== "automation" && domain !== "script") return reading(leaf);
  if (leaf.disabled) return t("Disabled in registry");
  const entity = leaf.entity;
  if (!entity) return reading(leaf);
  if (entity.state === "unavailable") return t("Unavailable");
  if (entity.state === "unknown") return t("Unknown");
  if (entity.state !== "on" && entity.state !== "off") return reading(leaf);

  const active = entity.state === "on";
  const status =
    domain === "automation"
      ? active
        ? t("Enabled")
        : t("Disabled")
      : active
        ? t("Running")
        : t("Idle");
  const sample = entity.reading;
  if (sample?.domain !== domain || !sample.triggered) return status;
  const time = Date.parse(sample.triggered);
  if (!Number.isFinite(time) || time > now + clockDifference) return status;
  dateTime ??= new Intl.DateTimeFormat(locale, {
    dateStyle: "short",
    timeStyle: "short",
  });
  return t("{0} · Last triggered {1}", status, dateTime.format(time));
}
