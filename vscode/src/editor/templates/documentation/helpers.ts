import { t } from "../../../i18n.ts";
import type { HoverCard } from "../../hover/hover-card.ts";
import { type Callable, signature } from "../template-functions.ts";
import descriptions from "./helpers.json" with { type: "json" };

// Reference page slugs come from the Home Assistant template function index.
// These explain existing calls. Only the connected home supplies completions.
const aliases = new Map([
  ["filter:count", "length"],
  ["filter:d", "default"],
  ["filter:e", "escape"],
  ["test:equalto", "eq"],
  ["test:greaterthan", "gt"],
  ["test:lessthan", "lt"],
]);
const tests = new Map([
  ["filter", "Checks whether a filter with this name is available."],
  ["test", "Checks whether a test with this name is available."],
  ["escaped", "Checks whether this value is marked safe for HTML."],
  ["lower", "Checks whether the letters in this text are lowercase."],
  ["upper", "Checks whether the letters in this text are uppercase."],
]);

export function helperCard(fn: Callable): HoverCard | undefined {
  const { name, kind } = fn;
  const test = kind === "test";
  const extra = test ? tests.get(name) : undefined;
  const slug =
    aliases.get(kind + ":" + name) ??
    (test && Object.hasOwn(descriptions, name + "_test")
      ? name + "_test"
      : name);
  const known = Object.hasOwn(descriptions, slug) && !extra;
  const description = extra
    ? t(extra)
    : known
      ? t(descriptions[slug as keyof typeof descriptions])
      : fn.description;
  if (!description && !fn.parameters) return;
  return {
    kind: "template",
    title: fn.parameters ? signature(fn) : name,
    value: test
      ? t("Jinja test")
      : kind === "filter"
        ? t("Jinja filter")
        : t("Template function"),
    description,
    docs: known
      ? "/template-functions/" + slug + "/"
      : extra
        ? "/docs/templating/"
        : undefined,
  };
}

const methods = new Map([
  ["items", "Iterate over a dictionary’s key and value pairs."],
  ["keys", "Get the keys in a dictionary."],
  ["values", "Get the values in a dictionary."],
  [
    "get",
    "Look up a key and return a fallback if it is missing. The fallback defaults to None.",
  ],
  [
    "split",
    "Split text into a list using a separator, or whitespace if omitted.",
  ],
  ["lower", "Convert text to lowercase."],
  ["upper", "Convert text to uppercase."],
  [
    "strip",
    "Remove whitespace or selected characters from both ends of a string.",
  ],
  ["replace", "Replace occurrences of one string with another."],
  ["startswith", "Check whether text starts with a prefix."],
  ["endswith", "Check whether text ends with a suffix."],
  ["join", "Use this string as the separator between a sequence of strings."],
  ["strftime", "Format a date or time using a pattern such as %H:%M."],
  ["isoformat", "Return an ISO-formatted date or time string."],
]);
export function methodCard(name: string): HoverCard | undefined {
  const description = methods.get(name);
  if (!description) return;
  return {
    kind: "template",
    title: "." + name + "()",
    value: t("Method"),
    description: t(description),
    docs:
      name === "strftime" || name === "isoformat"
        ? "/docs/templating/dates-and-times/"
        : "/docs/templating/debugging/#common-python-mistakes",
  };
}
