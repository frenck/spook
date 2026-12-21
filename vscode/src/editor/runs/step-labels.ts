import { serverText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";

type Data = Record<string, unknown>;

const entityPattern = /^[a-z0-9_]+\.[a-z0-9_]+$/;

// Home Assistant traces the validated lists, but stores the original YAML
// configuration. A single mapping can stand for a one-item list.
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function only(row: Data, ...keys: string[]) {
  const found = keys.filter((key) => Object.hasOwn(row, key));
  return found.length === 1 ? row[found[0]] : undefined;
}

function clean(text: string) {
  const line = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return line.length > 80 ? line.slice(0, 79) + "…" : line;
}

function humanize(type: string) {
  const words = type.replace(/_/g, " ");
  const label = words.charAt(0).toUpperCase() + words.slice(1);
  return serverText(label);
}

function entities(row: Data, skip?: string) {
  const target = mapping(row.target) ? row.target : {};
  const ids = [...list(row.entity_id), ...list(target.entity_id)].filter(
    (id): id is string =>
      typeof id === "string" && entityPattern.test(id) && id !== skip,
  );
  if (!ids.length) return "";
  return " · " + ids[0] + (ids.length > 1 ? " +" + (ids.length - 1) : "");
}

function trigger(row: Data) {
  const type = only(row, "trigger", "platform");
  return typeof type === "string" && /^[a-z0-9_.]+$/.test(type)
    ? t("{0} trigger", humanize(type)) + entities(row)
    : t("Trigger");
}

function condition(value: unknown) {
  if (typeof value === "string") return t("Template condition");
  if (!mapping(value)) return t("Condition");
  const type = value.condition;
  if (typeof type === "string" && /^[a-z0-9_.]+$/.test(type))
    return t("{0} condition", humanize(type)) + entities(value);
  const shorthand = ["and", "or", "not"].find((key) =>
    Object.hasOwn(value, key),
  );
  return shorthand ? t("{0} condition", humanize(shorthand)) : t("Condition");
}

const actions: [key: string, label: string][] = [
  ["if", "If"],
  ["choose", "Choose"],
  ["repeat", "Repeat"],
  ["parallel", "Parallel"],
  ["sequence", "Sequence"],
  ["delay", "Delay"],
  ["wait_template", "Wait for template"],
  ["wait_for_trigger", "Wait for trigger"],
  ["variables", "Set variables"],
  ["stop", "Stop"],
  ["event", "Fire event"],
  ["scene", "Activate scene"],
  ["set_conversation_response", "Set conversation response"],
  ["device_id", "Device action"],
];

function action(row: Data) {
  const call = only(row, "action", "service");
  if (typeof call === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(call))
    return call + entities(row, call);
  if (
    Object.hasOwn(row, "condition") ||
    ["and", "or", "not"].some((key) => Object.hasOwn(row, key))
  )
    return condition(row);
  const known = actions.find(([key]) => Object.hasOwn(row, key));
  return t(known ? known[1] : "Action");
}

// Indexes are digits only: Number() would also read "1e2" or "0x1".
function at(items: unknown, part: string | undefined) {
  return part && /^\d+$/.test(part) ? list(items)[Number(part)] : undefined;
}

function named(value: unknown, fallback: (row: Data) => string) {
  if (!mapping(value)) return;
  const alias = value.alias;
  return typeof alias === "string" && alias.trim()
    ? clean(alias)
    : fallback(value);
}

// Follow a trace path through the recorded configuration, the same way
// trace-paths.ts follows it through the YAML text.
function resolve(
  config: Data,
  path: string,
  onAction?: (node: Data) => void,
): string | undefined {
  const parts = path.split("/");
  const head = parts.shift();
  let node: unknown;
  let label: string | undefined;

  if (head === "trigger") {
    const triggers = list(only(config, "trigger", "triggers")).flatMap((row) =>
      mapping(row) &&
      Object.keys(row).length === 1 &&
      Object.hasOwn(row, "triggers")
        ? list(row.triggers)
        : [row],
    );
    const row = at(triggers, parts.shift());
    return parts.length ? undefined : named(row, trigger);
  }

  if (head === "condition") {
    node = at(only(config, "condition", "conditions"), parts.shift());
    return conditionPath(node, parts, conditionLabel(node));
  }

  if (head !== "action" && head !== "sequence") return;
  const root =
    head === "sequence" ? config.sequence : only(config, "action", "actions");
  node = at(root, parts.shift());
  label = named(node, action);

  while (parts.length && mapping(node)) {
    const key = parts.shift();
    if (
      key === "then" ||
      key === "else" ||
      key === "default" ||
      key === "sequence"
    ) {
      node = at(node[key], parts.shift());
      label = named(node, action);
    } else if (key === "if") {
      if (!parts.length) return t("If conditions");
      if (parts.shift() !== "condition") return;
      const check = at(node.if, parts.shift());
      return conditionPath(check, parts, conditionLabel(check));
    } else if (key === "choose") {
      const index = parts.shift();
      const option = at(node.choose, index);
      if (!mapping(option)) return;
      const title = named(option, () => t("Option {0}", Number(index) + 1));
      if (!parts.length) return title;
      const section = parts.shift();
      if (section === "conditions") {
        const check = at(option.conditions, parts.shift());
        return conditionPath(check, parts, conditionLabel(check));
      }
      if (section !== "sequence") return;
      node = at(option.sequence, parts.shift());
      label = named(node, action);
    } else if (key === "repeat") {
      const repeat = node.repeat;
      if (!mapping(repeat)) return;
      if (!parts.length) return t("Repeat iteration");
      const section = parts.shift();
      if (section === "while" || section === "until") {
        const check = at(repeat[section], parts.shift());
        return conditionPath(check, parts, conditionLabel(check));
      }
      if (section !== "sequence") return;
      node = at(repeat.sequence, parts.shift());
      label = named(node, action);
    } else if (key === "parallel") {
      // Each parallel branch has an implicit sequence, even a lone action.
      const branch = at(node.parallel, parts.shift());
      if (parts.shift() !== "sequence") return;
      const steps =
        mapping(branch) && Object.hasOwn(branch, "sequence")
          ? branch.sequence
          : branch;
      node = at(steps, parts.shift());
      label = named(node, action);
    } else if (key === "conditions" || key === "entity_id") {
      parts.unshift(key);
      return conditionPath(node, parts, label);
    } else return;
  }
  if (!parts.length && mapping(node)) onAction?.(node);
  return parts.length ? undefined : label;
}

function conditionLabel(value: unknown) {
  return typeof value === "string" ? condition(value) : named(value, condition);
}

function conditionPath(
  node: unknown,
  parts: string[],
  label: string | undefined,
): string | undefined {
  while (parts.length) {
    if (!mapping(node)) return;
    const key = parts.shift();
    const index = parts.shift();
    if (key === "entity_id") {
      const id = at(node.entity_id, index);
      return typeof id === "string" && entityPattern.test(id) && !parts.length
        ? (label ?? t("Condition")) + " · " + id
        : undefined;
    }
    if (key !== "conditions") return;
    const nested =
      node.condition === undefined
        ? only(node, "and", "or", "not")
        : node.conditions;
    node = at(nested, index);
    label = conditionLabel(node);
  }
  return label;
}

// A readable name for a recorded step, from its alias or what it does.
export function stepLabel(config: Data, path: string): string | undefined {
  if (!/^[a-z0-9_]+(?:\/[a-z0-9_]+)*$/.test(path)) return;
  return resolve(config, path);
}

export function stepLabels(config: Data, paths: Iterable<string>) {
  const labels = new Map<string, string>();
  for (const path of paths) {
    if (labels.has(path)) continue;
    const label = stepLabel(config, path);
    if (label) labels.set(path, label);
  }
  return labels;
}

export function stepResponse(config: Data, path: string) {
  let response: string | undefined;
  resolve(config, path, (node) => {
    if (
      typeof only(node, "action", "service") === "string" &&
      typeof node.response_variable === "string"
    )
      response = node.response_variable;
  });
  return response;
}
