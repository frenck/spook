import { t } from "../../i18n.ts";
import { isScalar } from "yaml";
import { cardSlots } from "./card-position.ts";
import { literal, type Problem } from "./dashboard-problem.ts";
import { energyFields } from "./energy-fields.ts";
import { referenceSource } from "./reference-source.ts";

function* keys(text: string, source: ReturnType<typeof referenceSource>) {
  if (!source) return;
  for (const card of cardSlots(source.root, source.safe)) {
    const type = literal(card.get("type", true), text)?.value;
    if (type === "statistics-graph") {
      const enabled = card.get("energy_date_selection", true);
      if (
        !isScalar(enabled) ||
        enabled.tag ||
        enabled.anchor ||
        enabled.value !== true
      )
        continue;
    } else if (!type || !Object.hasOwn(energyFields, type)) continue;

    const node = card.get("collection_key", true);
    if (
      !isScalar(node) ||
      node.tag ||
      node.anchor ||
      !node.range ||
      typeof node.value !== "string" ||
      !node.value ||
      /[\r\n]|{{|{%|{#/.test(node.value)
    )
      continue;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = node.range[0] + quote;
    const end = node.range[1] - quote;
    if (text.slice(start, end) === node.value)
      yield { start, end, value: node.value };
  }
}

export function energyKeyPosition(text: string, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  const before = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
  const match =
    /(?:^ *(?:- +)?|[{,] *)(?:collection_key|'collection_key'|"collection_key"):( *)(["']?)([\w.-]*)$/.exec(
      before,
    );
  if (!match) return;
  const [, gap, quote, left] = match;
  const start = offset - left.length;
  const end = offset + /^[\w.-]*/.exec(text.slice(offset))![0].length;
  if (quote && text[end] !== quote) return;
  if (!gap && (quote || start !== end)) return;
  const tail = text.slice(end + quote.length);
  if (!/^(?: *(?:[,}]|\r?\n|$)| +#)/.test(tail)) return;
  const prefix = gap ? "" : " ";
  const head = text.slice(0, start - quote.length) + prefix;
  const probe = head + "energy_probe" + tail;
  let found = false;
  const choices = new Set<string>();
  for (const key of keys(probe, referenceSource(probe))) {
    if (key.start === head.length) found = true;
    // Offer only strings that can be inserted safely even in unquoted flow YAML.
    else if (
      /^energy_[\p{L}\p{N}_. -]*$/u.test(key.value) &&
      !key.value.endsWith(" ")
    )
      choices.add(key.value);
  }
  if (found)
    return {
      start,
      end,
      quote,
      choices: [...choices],
      ...(prefix && { prefix }),
    };
}

export function energyKeyProblems(
  text: string,
  source = referenceSource(text),
): Problem[] {
  const results: Problem[] = [];
  for (const { start, end, value } of keys(text, source)) {
    if (!value.startsWith("energy_"))
      results.push({
        start,
        end,
        code: "dashboard.card.collection",
        message: t("Energy collection keys must start with energy_."),
      });
  }
  return results;
}
