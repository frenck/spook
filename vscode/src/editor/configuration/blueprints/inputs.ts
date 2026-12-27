import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  visit,
  type YAMLMap,
} from "yaml";

import { displayName } from "../../../connection/home.ts";
import { t } from "../../../i18n.ts";
import { parseRaw } from "../../yaml/parse.ts";
import { untaggedText } from "../../yaml/plain.ts";
import type { Span } from "../../yaml/spans.ts";
import { sectionDomain } from "../package-scope.ts";
import { selectorConfig } from "./selector.ts";

export type BlueprintProblem = Span & {
  message: string;
  kind?: "unused" | "missing" | "duplicate";
};
export type BlueprintInput = Span & {
  name: string;
  section?: string;
  description?: string;
  selector?: string;
  selectorConfig?: Record<string, unknown>;
  required: boolean;
};
export type Blueprint = {
  domain: string;
  name?: string;
  description?: string;
  // Whether what is made from it can get its ID from here. Only its file says.
  hasId?: boolean;
  inputs: Map<string, BlueprintInput>;
  refs: (Span & { name: string })[];
  problems: BlueprintProblem[];
};
export type BlueprintInstance = Span & {
  domain?: string;
  path: string;
  bodyStart: number;
  bodyEnd: number;
  inputKey?: number;
  missingInputSpan: Span;
  inputStart?: number;
  inputEnd?: number;
  inputInclude?: number;
  inputs: Map<string, Span>;
};

function root(text: string, lineCounter?: LineCounter) {
  const doc = parseRaw(text, { lineCounter });
  if (!doc.errors.length) return doc.contents;
}

function keyAt(node: unknown) {
  const name = untaggedText(node);
  if (
    name &&
    name !== "<<" &&
    !/[\p{Cc}\p{Cf}]/u.test(name) &&
    isScalar(node) &&
    node.range
  )
    return { name, start: node.range[0], end: node.range[1] };
}

function empty(node: unknown) {
  return (
    isScalar(node) &&
    node.type === "PLAIN" &&
    !node.tag &&
    /^(?:null|~)?$/i.test(node.source ?? "")
  );
}

function alwaysVisible(definition: YAMLMap, used: Set<string>) {
  const visible: unknown = definition.get("visible", true);
  if (!visible) return true;
  if (isScalar(visible))
    return (
      visible.type === "PLAIN" && /^(true|yes|on)$/i.test(visible.source ?? "")
    );
  for (const rule of isSeq(visible) ? visible.items : [visible]) {
    if (!isMap(rule)) continue;
    const field = untaggedText(rule.get("field", true));
    if (field) used.add(field);
  }
  // Home Assistant fills in hidden inputs at runtime. Avoid a missing-input
  // warning when a section or input depends on another field's value.
  return false;
}

export function blueprint(text: string): Blueprint | undefined {
  const doc = root(text);
  if (!isMap(doc)) return;
  const meta = doc.get("blueprint", true);
  if (!isMap(meta)) return;
  const domain = untaggedText(meta.get("domain", true));
  if (!domain) return;
  const inputs: Blueprint["inputs"] = new Map();
  const refs: Blueprint["refs"] = [];
  const problems: BlueprintProblem[] = [];
  const used = new Set<string>();

  function collect(
    group: YAMLMap,
    section?: { name: string; visible: boolean },
  ): boolean {
    for (const { key, value } of group.items) {
      const entry = keyAt(key);
      if (!entry || (!isMap(value) && !empty(value))) return false;
      const { name: id, start, end } = entry;
      const options = isMap(value) ? value : undefined;
      const name =
        displayName(untaggedText(options?.get("name", true)), id) || id;
      const visible = options ? alwaysVisible(options, used) : true;
      const children = options?.get("input", true);
      if (children) {
        if (
          section ||
          !isMap(children) ||
          !collect(children, { name, visible })
        )
          return false;
        continue;
      }
      if (inputs.has(id)) {
        problems.push({
          start,
          end,
          kind: "duplicate",
          message: t("Duplicate blueprint input across sections."),
        });
        continue;
      }
      const selector = options?.get("selector", true);
      inputs.set(id, {
        start,
        end,
        name,
        ...(section && { section: section.name }),
        description: untaggedText(options?.get("description", true)),
        selector: isMap(selector)
          ? untaggedText(selector.items[0]?.key)
          : undefined,
        selectorConfig: selectorConfig(selector, text),
        required:
          section?.visible !== false && visible && !options?.has("default"),
      });
    }
    return true;
  }
  const group = meta.get("input", true);
  if (group && !empty(group) && (!isMap(group) || !collect(group))) return;

  let complete = true;
  visit(doc, {
    Node(position, node) {
      if (isAlias(node) || node.tag?.startsWith("!include")) complete = false;
      // Home Assistant substitutes !input values before rendering templates.
      // Mapping keys and Jinja variable names do not bind blueprint inputs.
      if (position === "key" || !isScalar(node) || !node.range) return;
      if (node.tag === "!input") {
        const name = node.source ?? "";
        const [start, end] = node.range;
        refs.push({ name, start, end });
        used.add(name);
        if (name && !inputs.has(name))
          problems.push({ start, end, message: t("Unknown blueprint input.") });
      }
    },
  });
  if (complete) {
    for (const [id, { start, end }] of inputs)
      if (!used.has(id))
        problems.push({
          start,
          end,
          message: t("Unused blueprint input."),
          kind: "unused",
        });
  }
  return {
    domain,
    name: untaggedText(meta.get("name", true)),
    description: untaggedText(meta.get("description", true)),
    hasId: doc.has("id") || doc.has("<<"),
    inputs,
    refs,
    problems,
  };
}

function inputKeys(node: unknown) {
  if (!isMap(node) || node.tag) return;
  const inputs = new Map<string, Span>();
  for (const { key } of node.items) {
    const entry = keyAt(key);
    if (!entry || !isScalar(key) || key.type?.startsWith("BLOCK_")) return;
    inputs.set(entry.name, { start: entry.start, end: entry.end });
  }
  return inputs;
}

export function includedInputs(text: string) {
  return inputKeys(root(text));
}

function fromMapping(
  node: unknown,
  local = false,
): BlueprintInstance | undefined {
  if (!isMap(node)) return;
  const use = node.get("use_blueprint", true);
  if (!isMap(use) || !use.range) return;
  const path = keyAt(use.get("path", true));
  if (
    !path ||
    !path.name.endsWith(".yaml") ||
    /[\\:{}]/.test(path.name) ||
    path.name.split("/").some((part) => !part || part.startsWith("."))
  )
    return;

  const inputKey = keyAt(
    use.items.find((pair) => untaggedText(pair.key) === "input")?.key,
  );
  const anchor =
    inputKey ??
    keyAt(
      node.items.find((pair) => untaggedText(pair.key) === "use_blueprint")
        ?.key,
    );
  if (!anchor) return;
  const values = use.get("input", true);
  const inputInclude =
    local &&
    isScalar(values) &&
    values.tag === "!include" &&
    values.source?.trim() &&
    !values.type?.startsWith("BLOCK_")
      ? values.range?.[0]
      : undefined;
  const inputs =
    !values || empty(values) || inputInclude !== undefined
      ? new Map<string, Span>()
      : inputKeys(values);
  if (!inputs) return;
  return {
    path: path.name,
    start: path.start,
    end: path.end,
    bodyStart: use.range[0],
    bodyEnd: use.range[1],
    inputKey: inputKey?.start,
    missingInputSpan: { start: anchor.start, end: anchor.end },
    inputStart: values?.range?.[0],
    inputEnd: values?.range?.[1],
    ...(inputInclude !== undefined && { inputInclude }),
    inputs,
  };
}

export function instance(text: string) {
  return instanceOf(root(text));
}

// The same for YAML that was read already.
export function instanceOf(node: unknown) {
  return fromMapping(node);
}

function documentRows(node: unknown, domain?: string): BlueprintInstance[] {
  let rows: unknown[] = [node];
  if (isSeq(node)) rows = node.items;
  else if (domain === "script" && isMap(node) && !node.has("use_blueprint"))
    rows = node.items.map((pair) => pair.value);
  return rows.flatMap((row) => {
    const item = fromMapping(row, true);
    if (!item) return [];
    if (domain) item.domain = domain;
    return [item];
  });
}

// A package map adds exactly one level of package names. Never recursively
// search arbitrary action data for a key that happens to say use_blueprint.
function packages(node: unknown): BlueprintInstance[] {
  if (!isMap(node) || node.tag) return [];
  return node.items.flatMap(({ key, value }) =>
    keyAt(key) && isMap(value) && !value.tag ? sections(value, "package") : [],
  );
}

function sections(doc: YAMLMap, area?: string): BlueprintInstance[] {
  return doc.items.flatMap(({ key, value }) => {
    const name = sectionDomain(untaggedText(key) ?? "");
    if (name === "automation" || name === "script" || name === "template")
      return documentRows(value, name);
    if (
      name === "homeassistant" &&
      area !== "package" &&
      isMap(value) &&
      !value.tag
    )
      return packages(value.get("packages", true));
    // A standalone script dictionary has script IDs in place of domains.
    return area ? [] : (fromMapping(value, true) ?? []);
  });
}

export function instances(
  text: string,
  lineCounter?: LineCounter,
  area?: string,
): BlueprintInstance[] {
  const doc = root(text, lineCounter);
  if (area === "packages") return packages(doc);
  if (area === "homeassistant")
    return isMap(doc) && !doc.tag ? packages(doc.get("packages", true)) : [];
  if (area === "script:named") {
    const item = fromMapping(doc, true);
    return item ? [{ ...item, domain: "script" }] : [];
  }
  if (area === "automation" || area === "template" || area === "script")
    return documentRows(doc, area);
  if (area && area !== "root" && area !== "package") return [];
  if (!area && (!isMap(doc) || doc.has("use_blueprint")))
    return documentRows(doc);
  return isMap(doc) && !doc.tag ? sections(doc, area) : [];
}

export function instanceProblems(
  item: BlueprintInstance,
  definition: Blueprint,
) {
  const problems: BlueprintProblem[] = [];
  for (const [id, span] of item.inputs) {
    if (!definition.inputs.has(id))
      problems.push({ ...span, message: t("Unknown blueprint input.") });
  }
  if (item.inputInclude !== undefined) return problems;
  for (const [id, input] of definition.inputs) {
    if (input.required && !item.inputs.has(id))
      problems.push({
        ...item.missingInputSpan,
        kind: "missing",
        message: t("Missing required blueprint input “{0}”.", id),
      });
  }
  return problems;
}

// Keep source coordinates for Find All References without keeping the YAML.
export function instanceIndex(text: string, area?: string) {
  if (!text.includes("use_blueprint")) return;
  const lines = new LineCounter();
  const items = instances(text, lines, area);
  if (items.length) return { items, lines };
}
