import { isMap, isScalar, visit, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { automationSlots } from "../automations/automation-rows.ts";
import { cleanupRoots } from "../cleanup/roots.ts";
import {
  type ConfigurationDocument,
  configurationYaml,
} from "../configuration/sections.ts";
import { referenceTags } from "../configuration/tags.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { Finding } from "./validation.ts";

type Change = { start: number; end: number; text: string };
export type SyntaxFix = {
  title: string;
  changes: Change[];
  findings: Pick<Finding, "code" | "span">[];
};

const renamed = new Map([
  [
    "top_level_renamed",
    new Map([
      ["trigger", "triggers"],
      ["condition", "conditions"],
      ["action", "actions"],
    ]),
  ],
  ["trigger_platform", new Map([["platform", "trigger"]])],
  ["service_renamed", new Map([["service", "action"]])],
  [
    "template_keys",
    new Map([
      ["data_template", "data"],
      ["event_data_template", "event_data"],
      ["service_template", "action"],
    ]),
  ],
]);

export function legacyKey(code: string) {
  return renamed.has(code);
}

function change(
  text: string,
  span: Finding["key"],
  before: string,
  after: string,
) {
  if (!span) return;
  const source = text.slice(span.start, span.end);
  if (source === before) return { ...span, text: after };
  if (source === "'" + before + "'" || source === '"' + before + '"')
    return { start: span.start + 1, end: span.end - 1, text: after };
  return;
}

// A merge or computed key could already supply the replacement name.
function ambiguousKey(name: string) {
  return name === "<<" || /\{[{%#]|\[\[/.test(name);
}

// A dashboard gesture is one change. Converting only the action name would
// leave the frontend looking for the service under the wrong key.
function gesture(
  text: string,
  row: Record<string, unknown>,
  findings: Finding[],
): SyntaxFix | undefined {
  if (row.action !== "call-service" && row.action !== "perform-action") return;
  if (
    Object.hasOwn(row, "service") === Object.hasOwn(row, "perform_action") ||
    (Object.hasOwn(row, "service_data") && Object.hasOwn(row, "data"))
  )
    return;
  const changes: Change[] = [];
  for (const [name, next] of [
    ["action", "perform-action"],
    ["service", "perform_action"],
    ["service_data", "data"],
  ]) {
    if (!Object.hasOwn(row, name) || (name === "action" && row.action === next))
      continue;
    const field = findings.find((item) => item.path.at(-1) === name);
    if (!field) return;
    const edit =
      name === "action"
        ? change(text, field.value, "call-service", next)
        : change(text, field.key, name, next);
    if (!edit) return;
    changes.push(edit);
  }
  if (changes.length)
    return {
      title: t("Use modern dashboard action syntax"),
      changes,
      findings,
    };
}

// Lint identifies the semantic role. Only replace known literal tokens at
// exact paths, keeping comments, quoting, spacing and payloads untouched.
export function syntaxFixes(
  text: string,
  kind: DocumentKind,
  config: Record<string, unknown>,
  findings: Finding[],
) {
  if (Object.keys(config).some(ambiguousKey)) return [];
  const fixes: SyntaxFix[] = [];
  const gestures = new Map<Record<string, unknown>, Finding[]>();
  const seen = new Set<number>();
  for (const finding of findings) {
    const { code, path, exact, key } = finding;
    if (!exact || !key || seen.has(key.start)) continue;
    seen.add(key.start);
    const name = path.at(-1);
    if (typeof name !== "string") continue;
    let parent: unknown = config;
    for (const part of path.slice(0, -1)) {
      parent =
        typeof part === "number" && Array.isArray(parent)
          ? parent[part]
          : typeof part === "string" &&
              mapping(parent) &&
              Object.hasOwn(parent, part)
            ? parent[part]
            : undefined;
      if (mapping(parent) && Object.keys(parent).some(ambiguousKey)) {
        parent = undefined;
        break;
      }
      if (
        kind === "dashboard" &&
        mapping(parent) &&
        typeof parent.type === "string" &&
        parent.type.startsWith("custom:")
      ) {
        parent = undefined;
        break;
      }
    }
    if (!mapping(parent) || !Object.hasOwn(parent, name)) continue;
    if (kind === "dashboard") {
      if (
        code !== "dashboard_call_service" ||
        !/^(?:icon_)?(?:tap|hold|double_tap)_action$/.test(String(path.at(-2)))
      )
        continue;
      const group = gestures.get(parent) ?? [];
      group.push(finding);
      gestures.set(parent, group);
      continue;
    }
    const fix = rename(text, code, name, key, (field) =>
      Object.hasOwn(parent, field),
    );
    if (fix) fixes.push(fix);
  }
  for (const [row, group] of gestures) {
    const fix = gesture(text, row, group);
    if (fix) fixes.push(fix);
  }
  return fixes;
}

function rename(
  text: string,
  code: string,
  name: string,
  key: Finding["span"],
  has: (name: string) => boolean,
): SyntaxFix | undefined {
  const next = renamed.get(code)?.get(name);
  if (!next || has(next)) return;
  if (code === "service_renamed" || code === "template_keys") {
    // Home Assistant's ACTIONS_MAP gives some other step types priority
    // over a service call. Only rename keys on an unambiguous step.
    if (
      [
        "delay",
        "wait_template",
        "condition",
        "and",
        "or",
        "not",
        "device_id",
        "scene",
        "repeat",
        "choose",
        "wait_for_trigger",
        "variables",
        "if",
        "stop",
        "parallel",
        "sequence",
        "set_conversation_response",
      ].some(has)
    )
      return;
    const calls = ["service", "service_template", "action"].filter(has);
    if (name === "event_data_template") {
      if (!has("event") || calls.length) return;
    } else if (has("event") || calls.length !== 1) return;
  }
  const edit = change(text, key, name, next);
  if (edit)
    return {
      title: t("Rename “{0}” to “{1}”", name, next),
      changes: [edit],
      findings: [{ code, span: key }],
    };
}

const allowedTags = new Set(referenceTags.map(({ tag }) => tag));

// A local file has no server lint report. Match only known Home Assistant
// slots, never keys inside service data, variables or blueprint inputs.
export function configurationSyntaxFixes(
  document: ConfigurationDocument,
  domain?: string,
): SyntaxFix[] {
  const doc = configurationYaml(document);
  if (
    doc.errors.length ||
    doc.warnings.some((warning) => warning.code !== "TAG_RESOLVE_FAILED")
  )
    return [];

  const sections = cleanupRoots(document, domain);
  if (!sections.length) return [];

  // A shared mapping could also be used as ordinary data elsewhere.
  let unsafe = false;
  const ambiguous = new Set<YAMLMap>();
  visit(doc, {
    Value(_, node, parents) {
      if (
        isMap(node) &&
        (node.items.some(
          ({ key }) =>
            !isScalar(key) ||
            key.tag ||
            typeof key.value !== "string" ||
            ambiguousKey(key.value),
        ) ||
          (ambiguous.size &&
            parents.some((parent) => isMap(parent) && ambiguous.has(parent))))
      )
        ambiguous.add(node);
      if (
        node.anchor ||
        (node.tag && (!isScalar(node) || !allowedTags.has(node.tag)))
      ) {
        unsafe = true;
        return visit.BREAK;
      }
    },
    Alias() {
      unsafe = true;
      return visit.BREAK;
    },
  });
  if (unsafe) return [];

  const fixes: SyntaxFix[] = [];
  const text = document.getText();
  for (const { root, kind } of sections) {
    if (root.has("use_blueprint")) continue;
    if (root.has("sequence") !== (kind === "script")) continue;
    for (const [slot, row] of automationSlots(root, kind)) {
      if (ambiguous.has(row)) continue;
      if (
        slot !== "trigger" &&
        slot !== "step" &&
        !(slot === "root" && kind === "automation")
      )
        continue;
      for (const { key } of row.items) {
        if (
          !isScalar(key) ||
          key.tag ||
          !key.range ||
          typeof key.value !== "string"
        )
          continue;
        let code = "template_keys";
        if (slot === "root") code = "top_level_renamed";
        else if (slot === "trigger") code = "trigger_platform";
        else if (key.value === "service") code = "service_renamed";
        const span = {
          start: key.range[0],
          end: key.range[1],
        };
        const fix = rename(text, code, key.value, span, (field) =>
          row.has(field),
        );
        if (fix) fixes.push(fix);
      }
    }
  }
  return fixes;
}
