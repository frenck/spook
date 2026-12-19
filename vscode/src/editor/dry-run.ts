import { mapping } from "./action-catalog.ts";
import { callExample, verdict, type CallExample } from "./dry-expectation.ts";
import { compact } from "./hover-card.ts";

export type TriggerChoice = {
  label: string;
  description: string;
  index: number;
};

export function triggerItems(config: Record<string, unknown>): unknown[] {
  const root = config.triggers ?? config.trigger;
  const list = Array.isArray(root) ? root : [root];
  return list.flatMap((item) =>
    mapping(item) && Array.isArray(item.triggers) ? item.triggers : [item],
  );
}

export function triggerChoices(
  config: Record<string, unknown>,
): TriggerChoice[] {
  const choices: TriggerChoice[] = [];
  triggerItems(config).forEach((item, index) => {
    if (!mapping(item) || item.enabled === false) return;
    const type = item.trigger ?? item.platform;
    if (typeof type !== "string") return;
    const label = typeof item.alias === "string" ? item.alias : type;
    const entity = Array.isArray(item.entity_id)
      ? item.entity_id.join(", ")
      : item.entity_id;
    const detail = [
      item.id,
      entity,
      item.to != null ? "→ " + String(item.to) : undefined,
    ]
      .filter((v) => typeof v === "string")
      .join(" · ");
    choices.push({
      index,
      label: compact(label, 100),
      description: compact(
        ["#" + (index + 1), detail].filter(Boolean).join(" · "),
        140,
      ),
    });
  });
  return choices;
}

const endings = {
  finished: "Reached the end",
  condition_failed: "Condition not met",
  stopped: "Stopped",
  error: "Error",
  cannot_tell: "Inconclusive",
};

export type Prediction = {
  label: string;
  description?: string;
  detail?: string;
  path?: string;
};

function stepLabel(row: Record<string, unknown>) {
  if (typeof row.call === "string") return row.call;
  if (row.skipped) return "Skipped";
  if (row.result === false) return "Condition not met";
  if (row.result === true) return "Condition passed";
  if (row.result === null) return "Condition unknown";
  if (typeof row.if === "string") return "If · " + row.if;
  if (row.choose != null)
    return (
      "Choice · " +
      (typeof row.choose === "number" ? row.choose + 1 : row.choose)
    );
  if (row.delay != null) return "Delay";
  if (row.variables) return "Set variables";
  if (row.stop != null) return "Stop";
  return "Step";
}

function describe(row: Record<string, unknown>): Prediction {
  const path = typeof row.path === "string" ? row.path : undefined;
  const label = stepLabel(row);
  const details: string[] = [];
  if (mapping(row.entities)) details.push(...Object.keys(row.entities));
  if (mapping(row.data)) {
    for (const [key, value] of Object.entries(row.data))
      details.push(
        typeof value === "number" || typeof value === "boolean"
          ? key + " = " + value
          : key + " = …",
      );
  } else if (typeof row.data === "string") details.push("Data unknown");
  if (row.random) details.push("Random value");
  for (const key of ["unknown", "error", "note"])
    if (typeof row[key] === "string") details.push(row[key]);
  return {
    label: compact(label, 100),
    description: path,
    path,
    detail: compact(details.join(" · "), 220),
  };
}

export function prediction(value: unknown, checking = false) {
  if (
    !mapping(value) ||
    typeof value.ends !== "string" ||
    !Object.hasOwn(endings, value.ends) ||
    !Array.isArray(value.steps)
  )
    throw new Error("Spook returned an invalid dry run.");
  const conditions = mapping(value.conditions) ? value.conditions.checked : [];
  if (!Array.isArray(conditions)) throw new Error("Missing condition results.");
  const rows: Prediction[] = [];
  const examples: CallExample[] = [];
  for (const entry of [...conditions, ...value.steps]) {
    if (!mapping(entry)) throw new Error("Missing step results.");
    rows.push(describe(entry));
    const example = callExample(entry);
    if (example) examples.push(example);
  }
  if (typeof value.why === "string")
    rows.push({
      label: compact(value.why, 200),
      path: typeof value.at === "string" ? value.at : undefined,
    });
  if (mapping(value.trigger) && Array.isArray(value.trigger.not_given))
    rows.push({
      label: compact(
        "Missing trigger data · " + value.trigger.not_given.join(", "),
        180,
      ),
    });
  if (Array.isArray(value.notes))
    for (const note of value.notes)
      if (typeof note === "string") rows.push({ label: compact(note, 200) });
  const states = mapping(value.assume) ? value.assume : {};
  const usage = (id: string) =>
    Array.isArray(states.read) && states.read.includes(id)
      ? "Used"
      : Array.isArray(states.not_found) && states.not_found.includes(id)
        ? "Entity missing"
        : "Unused";
  return {
    title: endings[value.ends as keyof typeof endings],
    rows,
    usage,
    examples,
    check: checking ? verdict(value.expectation) : undefined,
  };
}
