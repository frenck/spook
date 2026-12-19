import type { Entity } from "../home/entities.ts";
import type { Target, TargetKind } from "../targets/target-registry.ts";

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
  fail: "close",
};

export type HoverCard = {
  kind: keyof typeof symbols;
  title: string;
  value?: string;
  id?: string;
  icon?: string;
  location?: string;
  colors?: { label: string; color: string }[];
  limits?: string;
  changed?: string;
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

export function targetCard(
  kind: TargetKind,
  target: Omit<Target, "search">,
  entity?: Entity,
): HoverCard {
  const title = entity?.name ?? target.name ?? target.id;
  const unavailable =
    entity && ["unavailable", "unknown"].includes(entity.state);
  const value = target.disabled
    ? "Disabled"
    : entity
      ? [entity.state || "(empty)", !unavailable && entity.unit]
          .filter(Boolean)
          .join(" ")
      : kind === "entity"
        ? "No current state"
        : undefined;
  const bounds = entity?.bounds;
  const limits =
    bounds &&
    [
      [bounds.min + "–" + bounds.max, entity?.unit].filter(Boolean).join(" "),
      bounds.step && "Step " + bounds.step,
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
    value,
    limits,
    id: title === target.id ? undefined : target.id,
    location: location || undefined,
    changed: entity?.changed,
    icon: entity?.icon ?? (bounds ? "mdi:tune-variant" : undefined),
  };
}
