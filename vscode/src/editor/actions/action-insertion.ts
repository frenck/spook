import { fieldKey } from "../completion/completion-items.ts";
import type { CompletionSource } from "../completion/source.ts";
import { targetSlot } from "../target-insertion/target-slot.ts";
import type { Details } from "./action-model.ts";

type Inputs = Omit<Details, "card">;

export function actionSlot(source: CompletionSource, offset: number) {
  const slot = targetSlot(source, offset);
  if (slot?.kind !== "action") return;
  const { start, end, prefix, indent } = slot;
  return { start, end, prefix, indent };
}

// The lines below the action itself: its target, then what it cannot do without.
// No example values, translations or arbitrary schema strings enter snippets.
export function actionInputs(
  details: Inputs,
  section = "data",
  targetValue?: string,
  // Fields that already have a value, written as YAML.
  values: Record<string, string> = {},
) {
  let index = 0;
  const lines: string[] = [];
  if (details.target)
    lines.push(
      "target:",
      "  " + details.target + ": " + (targetValue ?? "$" + ++index),
    );
  const required = details.fields.filter(
    ({ id, required }) =>
      required && id !== details.target && !Object.hasOwn(values, id),
  );
  const given = Object.entries(values);
  if (given.length || required.length) {
    lines.push(section + ":");
    for (const [id, value] of given)
      lines.push("  " + fieldKey(id) + ": " + value);
    for (const { id } of required)
      lines.push("  " + fieldKey(id) + ": $" + ++index);
  }
  if (details.response) lines.push("response_variable: $" + (index + 1));
  return lines;
}

// Keep the section's absolute columns, including the first list item's dash.
export function actionSnippet(
  details: Inputs,
  { prefix, indent }: NonNullable<ReturnType<typeof actionSlot>>,
  targetValue?: string,
  values?: Record<string, string>,
) {
  const inputs = actionInputs(details, "data", targetValue, values);
  const lines = [
    "- action: " + details.id,
    ...inputs.map((line) => "  " + line),
  ];
  return prefix + lines.join("\n" + indent);
}
