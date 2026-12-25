import { isMap, isScalar, parseDocument, visit, type YAMLMap } from "yaml";

import { locale, t } from "../../i18n.ts";
import { durationKeys, durationPosition } from "../completion/duration.ts";
import { placeholders } from "../configuration/tags.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";

const units = new Map<string, [number, string]>([
  ["days", [86_400_000, "One day is 24 hours."]],
  ["hours", [3_600_000, "One hour is 60 minutes."]],
  ["minutes", [60_000, "One minute is 60 seconds."]],
  ["seconds", [1_000, "One second is 1,000 milliseconds."]],
  ["milliseconds", [1, "One millisecond is one thousandth of a second."]],
]);

function formatUnit(name: string, value: number) {
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: name.slice(0, -1),
    unitDisplay: "long",
    useGrouping: false,
  }).format(value);
}

function total(row: YAMLMap, allowed: string[]) {
  let remaining = 0;
  for (const { key, value } of row.items) {
    if (
      !isScalar(key) ||
      typeof key.value !== "string" ||
      !allowed.includes(key.value) ||
      !isScalar(value) ||
      value.tag ||
      value.anchor ||
      value.type !== "PLAIN" ||
      typeof value.value !== "number" ||
      !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value.source ?? "")
    )
      return;
    const unit = units.get(key.value);
    if (!unit) return;
    // 1.001 seconds can multiply to just under 1001 in floating point.
    // Only keep whole milliseconds that round-trip to the original value.
    const ms = Math.round(value.value * unit[0]);
    if (ms / unit[0] !== value.value) return;
    remaining += ms;
    if (!Number.isSafeInteger(remaining)) return;
  }
  const parts: string[] = [];
  for (const [name, [size]] of units) {
    const count = Math.floor(remaining / size);
    if (count) parts.push(formatUnit(name, count));
    remaining %= size;
  }
  return parts.join(", ") || formatUnit("seconds", 0);
}

export async function durationHover(
  text: string,
  offset: number,
  kind: DocumentKind,
  data?: HomeData,
) {
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const match = /^ *(\w+):(?=\s|$)/.exec(text.slice(line));
  if (!match) return;
  const name = match[1];
  const unit = units.get(name);
  if (!unit) return;
  const position = durationPosition(text, offset, kind);
  if (!position) return;
  const allowed: string[] = await durationKeys(
    { ...position, existing: [] },
    data,
  ).catch(() => []);
  if (!allowed.includes(name)) return;

  // Completion probes a synthetic key. Use the original mapping for arithmetic
  // so duplicate units, missing values and templates never yield a partial sum.
  const doc = parseDocument(text, {
    stringKeys: true,
    customTags: placeholders,
    prettyErrors: false,
    logLevel: "error",
  });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return;
  let amount: string | undefined;
  const { start } = position;
  visit(doc, {
    Map(_, row) {
      if (
        !row.items.some(
          ({ key }) =>
            isScalar(key) && key.range?.[0] === start && key.value === name,
        )
      )
        return;
      amount = total(row, allowed);
      return visit.BREAK;
    },
  });
  return {
    start,
    end: start + name.length,
    title: t("Duration · {0}", name),
    description:
      t(unit[1]) +
      (amount ? " " + t("The total duration is {0}.", amount) : ""),
  };
}
