import { compareText } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { compact } from "../../hover/hover-card.ts";

// A Quick Pick label can contain VS Code icons. Keep home-supplied names literal.
export function display(value: string, limit = 100) {
  // Joining controls carry spelling in Persian and connect emoji sequences.
  const text = value.replace(/(?![\u200c\u200d])\p{Cf}/gu, "");
  return compact(text.replaceAll("$(", "＄("), limit);
}

export function attributePreview(name: string, value: unknown): string {
  if (
    /password|credential|secret|token|api[_-]?key|authorization|access[_-]?code/i.test(
      name,
    )
  )
    return "Hidden";
  if (Array.isArray(value)) return value.length + " items";
  if (mapping(value)) return Object.keys(value).length + " fields";
  if (typeof value === "string") {
    // Camera proxy paths and streams can carry credentials outside named fields.
    if (/(?:[a-z][a-z0-9+.-]*:)?\/\/|[?&][^\s?#&=]+=|^data:/i.test(value))
      return "Hidden";
    return display(value.slice(0, 256), 120) || "(empty)";
  }
  return String(value);
}

export function attributes(states: unknown, id: string) {
  if (!Array.isArray(states)) return [];
  const state = states.find((item) => mapping(item) && item.entity_id === id);
  if (!mapping(state) || !mapping(state.attributes)) return [];
  return Object.entries(state.attributes)
    .sort(([a], [b]) => compareText(a, b))
    .map(([name, value]) => ({
      name,
      label: display(name),
      description: attributePreview(name, value),
    }));
}

// Jinja accepts double-quoted string literals with escaped quotes and slashes.
export function attributeTemplate(id: string, name: string) {
  return `{{ state_attr(${JSON.stringify(id)}, ${JSON.stringify(name)}) }}`;
}
