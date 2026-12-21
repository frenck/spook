import {
  isAlias,
  isMap,
  isScalar,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import { fieldKey } from "../completion/completion-items.ts";
import type { InputFields } from "./input-schema.ts";
import { common, requiredFields, usesOptions } from "./required-fields.ts";
import { dashboardCalls } from "../dashboards/dashboard-calls.ts";
import { actionName, actionSteps } from "../completion/action-position.ts";
import {
  platformRows,
  type PlatformRow,
} from "../automations/automation-rows.ts";
import { placeholders } from "../configuration/tags.ts";
import type { HomeData } from "../home/home-data.ts";

type Owner =
  | PlatformRow
  | { scope: "action"; platform: string; row: YAMLMap; section?: string };

function* owners(root: YAMLMap): Generator<Owner> {
  if (root.has("views")) {
    for (const { row, name, section } of dashboardCalls(root))
      yield { scope: "action", platform: name, row, section };
    return;
  }
  for (const row of actionSteps(root)) {
    const platform = actionName(row);
    if (platform) yield { scope: "action", platform, row };
  }
  yield* platformRows(root);
}

function ownerAt(text: string, offset: number, configuration: boolean) {
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    customTags: configuration ? placeholders : undefined,
  });
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    root.has("use_blueprint")
  )
    return;
  let unsafe = false;
  visit(doc, {
    Node(key, node) {
      if (
        isAlias(node) ||
        node.anchor ||
        (node.tag &&
          (!configuration ||
            key === "key" ||
            !isScalar(node) ||
            !placeholders.some(({ tag }) => tag === node.tag)))
      ) {
        unsafe = true;
        return visit.BREAK;
      }
    },
  });
  if (unsafe) return;

  let current: Owner | undefined;
  for (const owner of owners(root)) {
    const [start, end] = owner.row.range!;
    if (
      offset < start ||
      offset > end ||
      (offset === end && text[end - 1] === "\n")
    )
      continue;
    if (!current || start > current.row.range![0]) current = owner;
  }
  return current;
}

function column(text: string, offset: number) {
  return offset - text.lastIndexOf("\n", offset - 1) - 1;
}

// Append to the mapping, preserving the last line's comment and the next
// sibling's indentation. An empty flow mapping can be replaced in place.
export function insertion(text: string, row: YAMLMap, section?: string) {
  const inputs = section ? row.get(section, true) : row;
  let indent = column(text, row.range![0]);
  let start = row.range![1];
  let header = "";
  const existing: string[] = [];
  if (isMap(inputs)) {
    const [first, last] = inputs.range!;
    if (inputs.flow) {
      if (!section || !/^\{ *\}$/.test(text.slice(first, last))) return;
      start = first;
      while (text[start - 1] === " ") start--;
      if (text[start - 1] !== ":" || !/^ *(?:\r?\n|$)/.test(text.slice(last)))
        return;
      return { existing, header, indent: indent + 2, start, end: last };
    }
    for (const { key } of inputs.items) {
      if (!isScalar(key) || typeof key.value !== "string" || key.value === "<<")
        return;
      existing.push(key.value);
    }
    indent = column(text, first);
    start = last;
  } else if (section) {
    if (inputs === undefined) header = " ".repeat(indent) + section + ":";
    else if (
      isScalar(inputs) &&
      !inputs.tag &&
      inputs.range &&
      inputs.range[0] === inputs.range[1]
    )
      start = inputs.range[0];
    else return;
    indent += 2;
  }
  while (start && text[start - 1] === " ") start--;
  if (text[start - 1] === "\n") {
    start--;
    if (text[start - 1] === "\r") start--;
  } else {
    while (start < text.length && !/[\r\n]/.test(text[start])) start++;
  }
  return { existing, header, indent, start, end: start };
}

export async function requiredInputs(
  text: string,
  offset: number,
  data: HomeData,
  configuration = false,
) {
  const owner = ownerAt(text, offset, configuration);
  if (!owner || owner.row.flow) return;
  const { row, platform, scope } = owner;
  const action = scope === "action";
  if (
    row.has("<<") ||
    (scope === "trigger" && row.has("platform") && row.has("trigger"))
  )
    return;
  if (
    action &&
    !owner.section &&
    (row.has("service_template") ||
      row.has("data_template") ||
      (row.has("service") && row.has("action")))
  )
    return;
  const section = action
    ? (owner.section ?? "data")
    : platform.includes(".") || usesOptions(scope, row)
      ? "options"
      : undefined;
  const site = insertion(text, row, section);
  if (!site) return;
  if (!section && row.has("options")) return;
  const schema: InputFields = action
    ? await data.schema(platform)
    : await data.platforms.schema(scope, platform);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const plans = [];
  const seen = new Set<string>();
  for (const branch of schema.choices ?? [schema]) {
    if (
      schema.choices &&
      site.existing.some(
        (key) =>
          !branch.has(key) && (section || action || !common[scope].has(key)),
      )
    )
      continue;
    const fields = requiredFields(scope, branch, site.existing);
    // A satisfied branch needs no edit. Don't prompt for a competing one.
    if (!fields.length) return;
    const key = [...fields].sort().join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    const lines = fields.map(
      (name, index) =>
        " ".repeat(site.indent) + fieldKey(name) + ": $" + (index + 1),
    );
    if (site.header) lines.unshift(site.header);
    plans.push({
      start: site.start,
      end: site.end,
      snippet: newline + lines.join(newline),
      fields,
    });
  }
  return plans.length ? plans : undefined;
}
