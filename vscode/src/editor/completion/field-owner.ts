import { t } from "../../i18n.ts";
import type { HoverCard } from "../hover/hover-card.ts";

type Owner =
  | { action: string; scriptEntity?: string }
  | { scope: "trigger" | "condition"; platform: string }
  | { scope: "action" | "trigger" | "condition" | "dashboard"; name: string };

const labels = {
  action: "Action",
  trigger: "Trigger",
  condition: "Condition",
  dashboard: "Card",
};

// Use the subtitle so the input type, available choices and target support
// still fit in the three fact rows. Entity values have their own cards.
export function fieldOwner(card: HoverCard, owner: Owner): HoverCard {
  if (card.kind !== "field" && card.kind !== "option") return card;
  const label =
    "action" in owner
      ? owner.scriptEntity
        ? "Script"
        : "Action"
      : labels[owner.scope];
  const id =
    "action" in owner
      ? (owner.scriptEntity ?? owner.action)
      : "platform" in owner
        ? owner.platform
        : owner.name;
  if (!id) return card;
  const field = card.id !== card.title && card.id !== id ? card.id : undefined;
  return { ...card, id: [t(label), id, field].filter(Boolean).join(" · ") };
}
