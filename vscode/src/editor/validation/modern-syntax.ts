import { mapping } from "../home/action-catalog.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { Finding } from "./validation.ts";

type Change = { start: number; end: number; text: string };
export type SyntaxFix = {
  title: string;
  changes: Change[];
  findings: Finding[];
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
    return { title: "Use modern dashboard action syntax", changes, findings };
}

// Lint identifies the semantic role. Only replace known literal tokens at
// exact paths, keeping comments, quoting, spacing and payloads untouched.
export function syntaxFixes(
  text: string,
  kind: DocumentKind,
  config: Record<string, unknown>,
  findings: Finding[],
) {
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
    const next = renamed.get(code)?.get(name);
    if (!next || Object.hasOwn(parent, next)) continue;
    if (
      next === "action" &&
      Object.hasOwn(parent, name === "service" ? "service_template" : "service")
    )
      continue;
    const edit = change(text, key, name, next);
    if (edit)
      fixes.push({
        title: `Rename “${name}” to “${next}”`,
        changes: [edit],
        findings: [finding],
      });
  }
  for (const [row, group] of gestures) {
    const fix = gesture(text, row, group);
    if (fix) fixes.push(fix);
  }
  return fixes;
}
