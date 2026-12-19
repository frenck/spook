import { targetSlot } from "../target-insertion/target-slot.ts";
import type { CompletionSource } from "../completion/source.ts";
import type { Details } from "./action-model.ts";

export function actionSlot(source: CompletionSource, offset: number) {
  const slot = targetSlot(source, offset);
  if (slot?.kind !== "action") return;
  const { start, end, prefix, indent } = slot;
  return { start, end, prefix, indent };
}

// Keep the section's absolute columns, including the first list item's dash.
// No example values, translations or arbitrary schema strings enter snippets.
export function actionSnippet(
  details: Details,
  { prefix, indent }: NonNullable<ReturnType<typeof actionSlot>>,
  targetValue?: string,
) {
  let index = 0;
  const lines = ["- action: " + details.id];
  if (details.target)
    lines.push(
      "  target:",
      "    " + details.target + ": " + (targetValue ?? "$" + ++index),
    );
  const required = details.fields.filter(
    (field) => field.required && field.id !== details.target,
  );
  if (required.length) {
    lines.push("  data:");
    for (const { id } of required) {
      const key = /^(?:true|false|null|yes|no|on|off|[0-9].*)$/.test(id)
        ? '"' + id + '"'
        : id;
      lines.push("    " + key + ": $" + ++index);
    }
  }
  if (details.response) lines.push("  response_variable: $" + ++index);
  return prefix + lines.join("\n" + indent);
}
