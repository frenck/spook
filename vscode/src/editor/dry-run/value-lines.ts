import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { Reason, Value } from "./facts.ts";
import { written } from "./words.ts";

// How many items of a list are named.
const mostItems = 10;

// How much is known of the part of a value with this name or place.
function known(value: Value, part: string | number) {
  if (value.known !== "partly") return "all";
  const inside = value.unknown.filter(({ at }) => at[0] === part);
  if (!inside.length) return "all";
  return inside.some(({ at }) => at.length === 1) ? "nothing" : "partly";
}

// What a value holds, name by name. A part that is not known says so.
export function valueLines(value: Value | undefined): string[] {
  if (!value || value.known === "nothing") return [];

  const lines: string[] = [];
  if (mapping(value.value))
    for (const [name, part] of Object.entries(value.value))
      switch (known(value, name)) {
        case "nothing":
          lines.push(t("{0}: not known", display(name)));
          break;
        case "partly":
          lines.push(t("{0}: only partly known", display(name)));
          break;
        case "all":
          lines.push(t("{0}: {1}", display(name), written(part)));
      }
  else if (value.known === "all") lines.push(written(value.value));
  else lines.push(t("Only a part of it is known."));

  if (value.cut) lines.push(t("The rest is too much to show."));
  return lines;
}

// The data a step sends along.
export function dataLine(
  value: Value | undefined,
  words: (reason: Reason) => string,
) {
  if (value?.known === "nothing")
    return t("Its data is not known.") + " " + words(value.why);
  const lines = valueLines(value);
  return lines.length ? t("With {0}", lines.join(" · ")) : undefined;
}

// The items a loop goes over.
export function itemsLine(items: Value | undefined) {
  if (!items || items.known === "nothing" || !Array.isArray(items.value))
    return;
  const all: unknown[] = items.value;
  const listed = all.slice(0, mostItems).map((item, index) => {
    switch (known(items, index)) {
      case "nothing":
        return t("not known");
      case "partly":
        return t("only partly known");
      case "all":
        return written(item);
    }
  });
  const rest = all.length - listed.length;
  if (items.cut) listed.push(t("The rest is too much to show."));
  else if (rest) listed.push(t("{0} more", rest));
  return listed.length ? t("The items: {0}", listed.join(" · ")) : undefined;
}
