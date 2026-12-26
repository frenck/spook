import translations from "../../../../custom_components/spook/translations/en.json" with { type: "json" };
import { t } from "../../i18n.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { Finds, Missing } from "../targets/ignore/missing.ts";

export const MAX_TEMPLATE_TEXT_LENGTH = 100_000;
const messages: Record<string, string> =
  translations.config_panel.code_editor.check;

// YAML checks also cover literal IDs outside templates. Only generic
// findings duplicate the local providers. Keep richer rename/deletion evidence.
const localCodes = new Map([
  ["unknown_action", "action.unknown"],
  ["unknown_entity", "target.missing"],
  ["unknown_device", "target.missing"],
  ["unknown_area_id", "target.missing"],
  ["unknown_floor_id", "target.missing"],
  ["unknown_label_id", "target.missing"],
]);

// The rules of Spook's panel read templates too. These are the ones where both
// mean the same, with what the panel calls it.
const sameInPanel: Record<string, Finds> = {
  unknown_entity: "entity",
  unknown_entity_renamed: "entity",
  unknown_entity_renamed_to: "entity",
  unknown_entity_deleted: "entity",
  not_entity_id: "entity",
  unknown_device: "device",
  unknown_area: "area",
  unknown_area_id: "area",
  unknown_floor: "floor",
  unknown_floor_id: "floor",
  unknown_label: "label",
  unknown_label_id: "label",
  unknown_action: "action",
  unknown_state: "state",
  unknown_state_suggestion: "state",
  unknown_state_always_a_number: "state",
  unknown_attribute: "attribute",
  unknown_attribute_suggestion: "attribute",
};

function missing(
  key: string,
  {
    entity_id: entity,
    value,
    action,
    state,
    attribute,
  }: Record<string, unknown>,
): Missing | undefined {
  const finds = Object.hasOwn(sameInPanel, key) && sameInPanel[key];
  if (!finds) return;
  if (finds === "state" || finds === "attribute") {
    const name = finds === "state" ? state : attribute;
    if (typeof entity !== "string" || typeof name !== "string") return;
    return { finds, id: entity + ":" + name, written: [entity, name] };
  }
  const id = value ?? action ?? entity;
  if (typeof id === "string") return { finds, id };
}

type Finding = {
  missing?: Missing;
  localCode?: string;
  renamed?: boolean;
  stateFix?: { entity: string; state: string; suggestion: string };
  start: number;
  end: number;
  message: string;
  severity: "error" | "warning" | "info";
};

function stateText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 255 &&
    value.trim() === value &&
    !/\p{Cc}/u.test(value)
  );
}

function invalid(): never {
  throw new Error(t("Spook returned an invalid template check result."));
}

function finding(value: unknown, length: number): Finding {
  if (!mapping(value)) invalid();
  const { from, to, severity, key, placeholders } = value;
  // Spook already converted Python offsets to the editor's UTF-16 units.
  if (
    typeof from !== "number" ||
    !Number.isInteger(from) ||
    from < 0 ||
    typeof to !== "number" ||
    !Number.isInteger(to) ||
    to < from ||
    to > length ||
    (severity !== "error" && severity !== "warning" && severity !== "info") ||
    typeof key !== "string" ||
    !Object.hasOwn(messages, key) ||
    !mapping(placeholders)
  )
    invalid();

  // Normalize the integration's named slots to VS Code's positional arguments.
  // Validate against the English source before inserting untrusted values.
  const values: string[] = [];
  const pattern = messages[key].replace(/\{(\w+)\}/g, (_, name: string) => {
    const replacement = placeholders[name];
    if (typeof replacement !== "string") invalid();
    return `{${values.push(replacement) - 1}}`;
  });
  const message = t(pattern, ...values);
  const { entity_id: entity, state, suggestion } = placeholders;
  const stateFix =
    key === "unknown_state_suggestion" &&
    typeof entity === "string" &&
    /^[a-z0-9]+(?:_[a-z0-9]+)*\.[a-z0-9]+(?:_[a-z0-9]+)*$/.test(entity) &&
    stateText(state) &&
    stateText(suggestion) &&
    state !== suggestion
      ? { entity, state, suggestion }
      : undefined;
  const localCode = localCodes.get(key);
  const gone = missing(key, placeholders);
  return {
    ...(localCode && { localCode }),
    ...(gone && { missing: gone }),
    ...(stateFix ? { stateFix } : {}),
    start: from,
    end: to,
    message,
    severity,
    ...(key === "unknown_entity_renamed_to" ? { renamed: true } : {}),
  };
}

export function checkTemplates(
  client: Pick<EditorClient, "request">,
  text: string,
  kind: DocumentKind,
) {
  return check(client, text, "yaml", { kind });
}

// A template without YAML around it, and the names that got a value to try it
// with.
export function checkTemplate(
  client: Pick<EditorClient, "request">,
  text: string,
  variables: string[],
) {
  return check(client, text, "jinja2", { kind: "tools", variables });
}

async function check(
  client: Pick<EditorClient, "request">,
  text: string,
  mode: "yaml" | "jinja2",
  context: { kind: DocumentKind | "tools"; variables?: string[] },
): Promise<Finding[]> {
  if (!text.includes("{{") && !text.includes("{%")) return [];
  if (
    text.length > MAX_TEMPLATE_TEXT_LENGTH * 2 ||
    (text.length > MAX_TEMPLATE_TEXT_LENGTH &&
      [...text].length > MAX_TEMPLATE_TEXT_LENGTH)
  )
    throw new Error(t("Spook can check up to 100,000 characters at once."));
  const result = await client.request("spook/template/check", {
    mode,
    text,
    context,
  });
  if (!mapping(result) || !Array.isArray(result.findings)) invalid();
  return result.findings.map((item) => finding(item, text.length));
}
