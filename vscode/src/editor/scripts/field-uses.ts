import {
  variableAt,
  variableBindings,
} from "../variables/variable-references.ts";
import { scriptFieldRange } from "./field-range.ts";

// Binding ranges include YAML quotes. A declaration lookup selects only
// the key inside them. Compare locations so a same-name local cannot match.
export function scriptFieldUses(text: string, offset: number) {
  if (!text.includes("fields")) return;
  const binding = variableAt(variableBindings(text, "script"), offset)?.binding;
  if (!binding) return;
  const { name, references } = binding;
  const definition = scriptFieldRange(text, name);
  if (
    !definition ||
    definition.start < binding.definition.start ||
    definition.end > binding.definition.end
  )
    return;
  return { name, definition, references };
}
