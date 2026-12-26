import { locale, t } from "../../i18n.ts";
import type { Entity } from "../home/entities.ts";
import type { Target, TargetKind } from "../targets/target-registry.ts";
import { whyQuestion } from "../why/question.ts";

const symbols = {
  history: "history",
  theme: "color-mode",
  navigation: "go-to-file",
  entity: "symbol-property",
  device: "device-desktop",
  area: "location",
  floor: "layers",
  label: "tag",
  action: "play",
  condition: "git-branch",
  trigger: "zap",
  field: "symbol-field",
  option: "symbol-value",
  template: "symbol-snippet",
  variable: "symbol-variable",
  pass: "check",
  fail: "error",
};

export type HoverCard = {
  kind: keyof typeof symbols;
  title: string;
  value?: string;
  id?: string;
  icon?: string;
  location?: string;
  labels?: string;
  colors?: { label: string; color: string }[];
  limits?: string;
  changed?: string;
  updated?: string;
  facts?: { label: string; value: string; kind?: "choices" }[];
  inspectAttributes?: boolean;
  // The question to ask about how it is now.
  question?: string;
  docs?: string;
  description?: string;
};

export function cardIcon(card: HoverCard) {
  return symbols[card.kind];
}

export function compact(text: string, limit: number) {
  const clean = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
  if (clean.length <= limit) return clean;
  const chars = Array.from(clean);
  return chars.length <= limit
    ? clean
    : chars.slice(0, limit - 1).join("") + "…";
}

export function referenceCard(
  kind: HoverCard["kind"],
  id: string,
  entry: { card?: HoverCard; detail?: string; description?: string },
): HoverCard {
  if (entry.card) return entry.card;
  const title = kind === "field" ? id : entry.detail || id;
  return {
    kind,
    title,
    value: kind === "field" && entry.detail !== id ? entry.detail : undefined,
    id: title === id ? undefined : id,
    description: entry.description,
  };
}

const lightModes = new Map([
  ["onoff", "On/off"],
  ["brightness", "Brightness"],
  ["color_temp", "Color temperature"],
  ["hs", "HS"],
  ["xy", "XY"],
  ["rgb", "RGB"],
  ["rgbw", "RGBW"],
  ["rgbww", "RGBWW"],
  ["white", "White"],
]);

function entityFacts(entity: Entity) {
  const facts: NonNullable<HoverCard["facts"]> = [];
  const sample = entity.reading;
  if (entity.deviceClass)
    facts.push({ label: t("Device class"), value: entity.deviceClass });
  switch (sample?.domain) {
    case "light": {
      if (entity.state === "on" && sample.brightness !== undefined)
        facts.push({
          label: t("Brightness"),
          value: Math.round((sample.brightness * 100) / 255) + "%",
        });
      if (entity.state === "on" && sample.kelvin !== undefined)
        facts.push({
          label: t("Color temperature"),
          value: sample.kelvin + " K",
        });
      // Supported modes remain useful before a light is turned on. Never
      // present arbitrary attribute text or a partial list as its capabilities.
      const modes = entity.colorModes?.map((mode) => lightModes.get(mode));
      if (
        modes?.length &&
        !entity.incompleteOptions?.includes("supported_color_modes") &&
        modes.every((mode) => mode !== undefined)
      )
        facts.push({
          label: t("Supported modes"),
          value: modes.map((mode) => t(mode)).join(", "),
        });
      break;
    }
    case "climate": {
      // The state is the HVAC mode. The installation's temperature unit
      // is not always included in the state attributes.
      const unit = entity.unit || "°";
      if (sample.current !== undefined)
        facts.push({ label: t("Current"), value: sample.current + unit });
      if (
        sample.low !== undefined &&
        sample.high !== undefined &&
        sample.low <= sample.high &&
        (entity.state === "heat_cool" || sample.target === undefined)
      )
        facts.push({
          label: t("Target range"),
          value: sample.low + "–" + sample.high + unit,
        });
      else if (sample.target !== undefined)
        facts.push({ label: t("Target"), value: sample.target + unit });
      if (sample.humidity !== undefined)
        facts.push({ label: t("Humidity"), value: sample.humidity + "%" });
      break;
    }
    case "cover":
      if (sample.position !== undefined)
        facts.push({
          label: t("Position"),
          value: t("{0}% open", sample.position),
        });
      break;
    case "fan":
      if (sample.speed !== undefined && entity.state === "on")
        facts.push({ label: t("Speed"), value: sample.speed + "%" });
      break;
    case "automation":
    case "script":
      if (sample.triggered)
        facts.push({
          label: t("Last triggered"),
          value: new Date(sample.triggered).toLocaleString(locale, {
            dateStyle: "medium",
            timeStyle: "short",
          }),
        });
      if (sample.mode) facts.push({ label: t("Run mode"), value: sample.mode });
      if (sample.runs !== undefined) {
        const limited = sample.mode === "queued" || sample.mode === "parallel";
        facts.push({
          label:
            sample.mode === "queued"
              ? t("Running or queued")
              : t("Current runs"),
          value:
            limited && sample.max !== undefined
              ? t("{0} of {1}", sample.runs, sample.max)
              : String(sample.runs),
        });
      }
      break;
    default:
      break;
  }
  return facts.length ? facts.slice(0, 3) : undefined;
}

function entityState(entity: Entity) {
  const { state, id } = entity;
  if (state === "on" || state === "off") {
    if (id.startsWith("automation."))
      return state === "on" ? t("Enabled (on)") : t("Disabled (off)");
    if (id.startsWith("script."))
      return state === "on" ? t("Running (on)") : t("Idle (off)");
  }
  return state || t("(empty)");
}

const metadata = new Set([
  "friendly_name",
  "supported_features",
  "unit_of_measurement",
  "icon",
  "device_class",
]);

function currentValue(kind: TargetKind, entity?: Entity) {
  if (!entity) return kind === "entity" ? t("No current state") : undefined;
  const unavailable = ["unavailable", "unknown"].includes(entity.state);
  const unit =
    !unavailable && entity.reading?.domain !== "climate" && entity.unit;
  return [entityState(entity), unit].filter(Boolean).join(" ");
}

export function targetCard(
  kind: TargetKind,
  target: Omit<Target, "search">,
  entity?: Entity,
): HoverCard {
  const title = entity?.name ?? target.name ?? target.id;
  const bounds = entity?.bounds;
  const limits =
    bounds &&
    [
      [bounds.min + "–" + bounds.max, entity?.unit].filter(Boolean).join(" "),
      bounds.step && t("In steps of {0}", bounds.step),
    ]
      .filter(Boolean)
      .join(" · ");
  const location = target.detail
    ?.split(" · ")
    .filter((part) => part !== title)
    .join(" · ");
  return {
    kind,
    title,
    value: target.disabled ? t("Disabled") : currentValue(kind, entity),
    limits,
    id: title === target.id ? undefined : target.id,
    location: location || undefined,
    labels: target.labelNames?.join(", "),
    changed: entity?.changed,
    updated: entity?.updated,
    facts: entity && !target.disabled ? entityFacts(entity) : undefined,
    inspectAttributes:
      kind === "entity" &&
      !target.disabled &&
      entity?.attributeNames?.some((key) => !metadata.has(key)),
    question:
      kind === "entity" && entity && !target.disabled
        ? whyQuestion(entity)
        : undefined,
    icon: entity?.icon ?? (bounds ? "mdi:tune-variant" : undefined),
  };
}

export function overKey(text: string, offset: number) {
  // Avoid parsing when hovering ordinary values. Verify actual keys in the tree.
  return (
    /^[a-z_'"]+[ \t]*:/.test(text.slice(offset, offset + 80)) &&
    /(?:^|[\n,{?-])[ \t]*['"]?[a-z_]*$/.test(
      text.slice(Math.max(0, offset - 80), offset),
    )
  );
}
