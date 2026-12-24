import { mapping } from "../../../protocol/values.ts";
import { finds, type Finds, type Missing } from "./missing.ts";

export const itemKinds = ["automation", "script", "dashboard"] as const;
export type Item = { kind: (typeof itemKinds)[number]; key: string };

// Everything one rule of the panel found in one item. The panel ignores all of
// it at once, so this is also what goes quiet together.
export type Finding = {
  finds: Finds;
  issue: string;
  ids: string[];
  ignored: boolean;
  until?: number;
};
export type Answer = {
  excluded: boolean;
  findings: Finding[];
  // The rules that are off, by what they find.
  off: ReadonlyMap<Finds, string>;
};

export type Verdict =
  // With the finding of the panel, when it has this one right now.
  | { state: "shown"; finding?: Finding }
  | { state: "ignored"; finding: Finding }
  | { state: "off"; rule: string }
  | { state: "excluded" };

export const itemId = ({ kind, key }: Item) => kind + ":" + key;

const isFinds = (value: unknown): value is Finds =>
  finds.some((known) => known === value);

function finding(raw: unknown): Finding | undefined {
  if (
    !mapping(raw) ||
    typeof raw.issue_id !== "string" ||
    !Array.isArray(raw.ids) ||
    !raw.ids.every((id): id is string => typeof id === "string") ||
    typeof raw.ignored !== "boolean"
  )
    throw new Error("Unexpected finding");
  // A Spook that finds more than this extension knows is no reason to doubt
  // the rest.
  if (!isFinds(raw.finds)) return;
  const until = typeof raw.until === "string" ? Date.parse(raw.until) : NaN;
  return {
    finds: raw.finds,
    issue: raw.issue_id,
    ids: raw.ids,
    ignored: raw.ignored,
    ...(Number.isFinite(until) && { until }),
  };
}

// By item. One that the home does not know is not in it.
export function readAnswers(raw: unknown) {
  if (
    !mapping(raw) ||
    !Array.isArray(raw.items) ||
    !Array.isArray(raw.switched_off)
  )
    throw new Error("Unexpected answer");
  const off = new Map<string, Map<Finds, string>>();
  for (const row of raw.switched_off) {
    if (
      !mapping(row) ||
      typeof row.kind !== "string" ||
      typeof row.rule_id !== "string" ||
      !isFinds(row.finds)
    )
      continue;
    const rules = off.get(row.kind) ?? new Map<Finds, string>();
    off.set(row.kind, rules.set(row.finds, row.rule_id));
  }

  const answers = new Map<string, Answer>();
  for (const row of raw.items) {
    if (
      !mapping(row) ||
      typeof row.key !== "string" ||
      typeof row.excluded !== "boolean" ||
      !Array.isArray(row.findings)
    )
      throw new Error("Unexpected item");
    const kind = itemKinds.find((known) => known === row.kind);
    if (!kind) continue;
    answers.set(itemId({ kind, key: row.key }), {
      excluded: row.excluded,
      findings: row.findings.flatMap((item) => finding(item) ?? []),
      off: off.get(kind) ?? new Map(),
    });
  }
  return answers;
}

// What a rule that is off or an item that is left out would have found, nobody
// knows. Then it has to be saved at least: what somebody only just wrote, no
// rule has looked at.
export function verdict(
  answer: Answer | undefined,
  { finds, id }: Missing,
  saved: () => boolean,
): Verdict {
  if (!answer) return { state: "shown" };
  const found = answer.findings.filter(
    (item) => item.finds === finds && item.ids.includes(id),
  );
  const rule = answer.off.get(finds);
  if ((rule || answer.excluded) && (found.length || saved()))
    return rule ? { state: "off", rule } : { state: "excluded" };

  // While a rule looks again, its last finding can still be there next to the
  // new one.
  const open = found.find((item) => !item.ignored);
  if (open || !found.length) return { state: "shown", finding: open };
  return { state: "ignored", finding: found[0] };
}

const part = /[\p{L}\p{N}_-]/u;

// How often a text names this, and not something longer with this in it.
export function uses(text: string, id: string) {
  let count = 0;
  for (
    let at = text.indexOf(id);
    at >= 0 && id;
    at = text.indexOf(id, at + id.length)
  )
    if (
      !part.test(text[at - 1] ?? "") &&
      !part.test(text[at + id.length] ?? "")
    )
      count++;
  return count;
}
