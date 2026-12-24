import { countText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { Listeners } from "../templates/render.ts";

const maxLines = 500;
const maxLength = 20_000;
const maxNames = 20;

export type Shown = {
  // What kind of value it is, and how much of it.
  type: string;
  text: string;
  empty: boolean;
  // How much of it is not there.
  cut: string;
};

const linesOf = (text: string) => text.split("\n").length;

function typeOf(value: unknown) {
  if (typeof value === "string")
    return [
      t("Text"),
      countText([...value].length, "{0} character", "{0} characters"),
      ...(value.includes("\n")
        ? [countText(linesOf(value), "{0} line", "{0} lines")]
        : []),
    ];
  if (value === null) return [t("Nothing")];
  if (typeof value === "boolean") return [t("Boolean")];
  if (typeof value === "number") return [t("Number")];
  if (Array.isArray(value))
    return [t("List"), countText(value.length, "{0} item", "{0} items")];
  if (mapping(value))
    return [
      t("Mapping"),
      countText(Object.keys(value).length, "{0} field", "{0} fields"),
    ];
  return [t("Unknown")];
}

// The whole of it, like it goes to the clipboard.
export function wholeText(value: unknown) {
  if (typeof value === "string") return value;
  // The name that a template has for it.
  if (value === null) return "None";
  return JSON.stringify(value, null, 2) ?? "";
}

export function shownResult(value: unknown): Shown {
  const whole = wholeText(value);
  const lines = whole.split("\n");
  let text = lines.slice(0, maxLines).join("\n");
  let cut = "";
  if (text.length > maxLength) {
    // Never half an emoji.
    text = text.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "");
    cut = countText(
      whole.length - text.length,
      "Cut here. {0} more character.",
      "Cut here. {0} more characters.",
    );
  } else if (lines.length > maxLines)
    cut = countText(
      lines.length - maxLines,
      "Cut here. {0} more line.",
      "Cut here. {0} more lines.",
    );
  return {
    type: typeOf(value).join(" · "),
    text,
    empty: whole === "",
    cut,
  };
}

function few(names: string[]) {
  const rest = names.length - maxNames;
  return (
    names.slice(0, maxNames).join(", ") +
    (rest > 0 ? " " + t("and {0} more", rest) : "")
  );
}

// Home Assistant does not run this one again by itself.
export const standsStill = ({ all, entities, domains, time }: Listeners) =>
  !all && !time && !entities.length && !domains.length;

// What makes the result change.
export function listensTo({ all, entities, domains, time }: Listeners) {
  const rows: string[] = [];
  if (all) rows.push(t("All entity states"));
  else {
    if (entities.length) rows.push(t("Entities · {0}", few(entities)));
    if (domains.length) rows.push(t("Domains · {0}", few(domains)));
  }
  if (time) rows.push(t("Time · every minute"));
  return rows.length ? rows : [t("Nothing in your home")];
}
