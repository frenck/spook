import type { TextDocument } from "vscode";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { valueCompletions } from "../blueprints/value-suggestions.ts";
import { fieldsOf, selectorKind } from "../completion/action-fields.ts";
import type { CompletionSource } from "../completion/source.ts";
import { scriptCallSelector } from "./call-selector.ts";
import { scriptFieldSelector } from "./field-values.ts";
import { directScript } from "./identities.ts";

function supported(selector: unknown) {
  return (
    mapping(selector) &&
    Object.keys(selector).length === 1 &&
    (selectorKind(selector) ||
      "target" in selector ||
      (mapping(selector.select) && selector.select.multiple === true))
  );
}

// A field of a script takes values the way an input of a blueprint does.
function fieldInput(id: string, field: unknown) {
  if (!mapping(field) || !mapping(field.selector)) return;
  return {
    id,
    name: typeof field.name === "string" ? field.name : id,
    required: field.required === true,
    selector: field.selector,
  };
}

export async function scriptSelectorItems(
  doc: TextDocument,
  source: CompletionSource,
  offset: number,
  current: () => boolean,
) {
  const { text, data, kind, start } = source;
  if (kind === "script" && text.includes("fields")) {
    const field = scriptFieldSelector(text, offset);
    if (field && supported(field.input.selector))
      return valueCompletions(doc, field, data, current, start);
  }
  if (!data && !source.readScript) return;
  const call = scriptCallSelector(text, offset);
  if (!call) return;
  if (!data) {
    if (call.scriptEntity || !directScript(call.action)) return;
    const fields = await source.readScript?.(call.action);
    const id = call.position.input;
    if (!current() || !fields || !Object.hasOwn(fields, id)) return;
    const input = fieldInput(id, fields[id]);
    if (!input) return;
    const { position } = call;
    return valueCompletions(
      doc,
      { position, input },
      undefined,
      current,
      start,
    );
  }
  const action = call.scriptEntity
    ? (await data.scripts()).action(call.scriptEntity)
    : call.action;
  if (!action || !directScript(action) || !current()) return;
  const { services, draftScripts } = await data.actions();
  if (!current()) return;
  const { position } = call;
  const id = position.input;
  const input = fieldInput(id, fieldsOf(services, action).get(id));
  if (!input || !supported(input.selector)) return;
  // Single IDs already have live state details in the action provider.
  const kindId = selectorKind(input.selector);
  const settings = kindId && input.selector[kindId];
  if (kindId && !(mapping(settings) && settings.multiple === true)) return;
  const items = await valueCompletions(
    doc,
    { position, input },
    data,
    current,
    start,
  );
  if (draftScripts?.has(action))
    for (const item of items ?? [])
      item.detail = [t("Unsaved script"), item.detail]
        .filter(Boolean)
        .join(" · ");
  return items;
}
