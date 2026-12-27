import { dateTimeText, listText, t } from "../../../i18n.ts";
import type { HoverCard } from "../../hover/hover-card.ts";
import type { Finding, Verdict } from "./ignored.ts";
import type { Finds, Missing } from "./missing.ts";

const most = 10;

// All of them, or the first ones and how many more there are.
export function names(ids: string[]) {
  return ids.length > most
    ? t("{0} and {1} more", ids.slice(0, most).join(", "), ids.length - most)
    : listText(ids);
}

export function question(
  { id }: Missing,
  { ids }: Finding,
  item: string,
  changed: boolean,
) {
  const others = ids.filter((other) => other !== id);
  return {
    message: t("Ignore “{0}” in the whole home?", id),
    detail: [
      changed && t("This changed while you were looking. It is this now."),
      others.length && t("This also ignores {0} in {1}.", names(others), item),
      t(
        "Spook’s panel and VS Code stop warning about it, for everybody in this home.",
      ),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

function cardKind(finds: Finds): HoverCard["kind"] {
  if (finds === "trigger_id") return "trigger";
  return finds === "state" || finds === "attribute" ? "entity" : finds;
}

// Why a warning that is true shows no line.
export function quietCard(
  { finds, id }: Missing,
  verdict: Exclude<Verdict, { state: "shown" }>,
  item: string,
  message: string,
): HoverCard {
  // A state or an attribute is not a thing of its own that can be gone from the
  // home.
  const gone = finds !== "state" && finds !== "attribute";
  const card = { kind: cardKind(finds), title: id };
  if (verdict.state === "off")
    return {
      ...card,
      value: gone
        ? t("Not found. This check is off in Spook’s panel.")
        : t("This check is off in Spook’s panel."),
      description: message,
    };
  if (verdict.state === "excluded")
    return {
      ...card,
      value: gone
        ? t("Not found. Spook skips this item.")
        : t("Spook skips this item."),
      description: t(
        "{0} is on the list of what Spook skips, or in something that is.",
        item,
      ),
    };
  const { until } = verdict.finding;
  return {
    ...card,
    value: gone
      ? t("Not found. Ignored in Spook’s panel.")
      : t("Ignored in Spook’s panel."),
    description:
      until === undefined
        ? message
        : t("Until {0}. Then it is back.", dateTimeText(until)),
  };
}
