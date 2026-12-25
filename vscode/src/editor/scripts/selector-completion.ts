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
      return valueCompletions(
        doc,
        field.position,
        field.input,
        data,
        current,
        start,
      );
  }
  if (!data && !source.readScript) return;
  const call = scriptCallSelector(text, offset);
  if (!call) return;
  if (!data) {
    if (call.scriptEntity || !directScript(call.action)) return;
    const fields = await source.readScript?.(call.action);
    const id = call.position.input;
    if (!current() || !fields || !Object.hasOwn(fields, id)) return;
    const field = fields[id];
    if (!mapping(field) || !mapping(field.selector)) return;
    return valueCompletions(
      doc,
      call.position,
      {
        id,
        name: typeof field.name === "string" ? field.name : id,
        required: field.required === true,
        selector: field.selector,
      },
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
  const id = call.position.input;
  const field = fieldsOf(services, action).get(id);
  if (!field || !mapping(field.selector) || !supported(field.selector)) return;
  // Single IDs already have live state details in the action provider.
  const kindId = selectorKind(field.selector);
  const settings = kindId && field.selector[kindId];
  if (kindId && !(mapping(settings) && settings.multiple === true)) return;
  const items = await valueCompletions(
    doc,
    call.position,
    {
      id,
      name: typeof field.name === "string" ? field.name : id,
      required: field.required === true,
      selector: field.selector,
    },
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
