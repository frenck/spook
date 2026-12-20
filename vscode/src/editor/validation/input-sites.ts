import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import { inputKey } from "./input-schema.ts";
import { dashboardCalls } from "../dashboards/dashboard-calls.ts";
import type { ValidationSection } from "../configuration/sections.ts";
import { placeholders } from "../configuration/tags.ts";
import { platformRows } from "../automations/automation-rows.ts";
import { common, usesOptions } from "./required-fields.ts";
import type { Scope } from "../home/platform-data.ts";
import { actionName, actionSteps } from "../completion/action-position.ts";
export type Mode = "all" | "values" | "keys";

type Literal = {
  field: string;
  index?: number;
  value: number | string;
  quote: string;
  start: number;
  end: number;
};

// Bound background requests even when a large draft contains many actions.
const maxPerScope = 16;

export type Source = Scope | "action";
export type Key = {
  field: string;
  start: number;
  end: number;
  quote: string;
  length?: number;
  existing: Map<string, number>;
};
type Site = { start: number; end: number; existing: string[] };
export type Group = {
  scope: Source;
  name: string;
  inputs: Literal[];
  keys: Key[];
  sites: Site[];
};

export function literalInputs(
  source: string | ValidationSection,
  groups: Map<string, Group>,
  counts: Record<Source, number>,
  mode: Mode,
  offset?: number,
) {
  const local = typeof source !== "string";
  const text = local ? source.text : source;
  const base = local ? source.start : 0;
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    customTags: local ? placeholders : undefined,
  });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return;
  if (doc.contents.has("use_blueprint")) return;

  // An edit inside an anchor can change other callers too.
  let shared = false;
  visit(doc, {
    Collection(_, node) {
      // An alias outside this section will not appear in the projected tree.
      if (!node.anchor || !local) return;
      shared = true;
      return visit.BREAK;
    },
    Alias() {
      shared = true;
      return visit.BREAK;
    },
  });
  if (shared) return;

  function collect(
    scope: Source,
    name: string,
    row: YAMLMap,
    discriminator: string,
    section?: string,
    checkRequired = true,
  ) {
    const classic = section === undefined;
    const data = section ? row.get(section, true) : row;
    const action = row.get(discriminator, true);
    if (!isScalar(action) || action.tag) return;
    if (
      data !== undefined &&
      !isMap(data) &&
      !(
        isScalar(data) &&
        !data.tag &&
        data.range &&
        data.range[0] === data.range[1]
      )
    )
      return;
    const pairs = isMap(data) ? data.items : [];
    const id = scope + ":" + name;
    let group = groups.get(id);
    if (!group && counts[scope] >= maxPerScope) return;
    const ensureGroup = () => {
      if (!group) {
        group = { scope, name, inputs: [], keys: [], sites: [] };
        groups.set(id, group);
        counts[scope]++;
      }
      return group;
    };
    const existing = new Map<string, number>();
    if (mode !== "values" && checkRequired) {
      const owner = section && row.has(section) ? section : discriminator;
      const key = row.items.find(
        ({ key }) => isScalar(key) && key.value === owner,
      )?.key;
      const names = pairs.map(({ key }) =>
        isScalar(key) &&
        !key.tag &&
        typeof key.value === "string" &&
        !/\{\{|\{%|<<|\[\[/.test(key.value)
          ? key.value
          : undefined,
      );
      if (
        isScalar(key) &&
        key.range &&
        names.every((name): name is string => name !== undefined)
      ) {
        const start = key.range[0] + base;
        const end = key.range[1] + base;
        if (offset === undefined || (offset >= start && offset <= end))
          ensureGroup().sites.push({ start, end, existing: names });
      }
    }
    for (const { key, value } of pairs) {
      if (!isScalar(key) || typeof key.value !== "string") continue;
      if (classic && scope !== "action" && common[scope].has(key.value))
        continue;
      if (
        mode !== "values" &&
        key.range &&
        !key.anchor &&
        !key.tag &&
        inputKey(key.value)
      ) {
        existing.set(key.value, key.range[0] + base);
        const [start, end] = key.range;
        const raw = text.slice(start, end);
        const quote = raw[0] === "'" || raw[0] === '"' ? raw[0] : "";
        if (
          raw === quote + key.value + quote &&
          (offset === undefined ||
            (offset >= base + start && offset <= base + end))
        )
          ensureGroup().keys.push({
            field: key.value,
            start: start + base,
            end: end + base,
            quote,
            existing,
            length: isSeq(value) && !value.tag ? value.items.length : undefined,
          });
      }
      if (mode === "keys") continue;
      const items = isSeq(value) ? value.items : [value];
      for (const [index, item] of items.entries()) {
        if (!isScalar(item) || item.anchor || !item.range) continue;
        const start = item.range[0] + base;
        const end = item.range[1] + base;
        if (offset !== undefined && (offset < start || offset > end)) continue;
        if (typeof item.value === "string") {
          // Skip dynamic values, coercible strings, and block scalars.
          if (
            !/^[a-z_][a-z0-9_-]{2,63}$/i.test(item.value) ||
            !["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(
              item.type ?? "",
            ) ||
            /^(yes|no|true|false|on|off|null)$/i.test(item.value)
          )
            continue;
        } else if (
          typeof item.value !== "number" ||
          !Number.isFinite(item.value)
        )
          continue;
        ensureGroup().inputs.push({
          field: key.value,
          index: isSeq(value) ? index : undefined,
          value: item.value,
          quote:
            item.type === "QUOTE_SINGLE"
              ? "'"
              : item.type === "QUOTE_DOUBLE"
                ? '"'
                : "",
          start,
          end,
        });
      }
    }
  }
  if (local ? source.kind === "dashboard" : doc.contents.has("views")) {
    for (const call of dashboardCalls(doc.contents))
      collect(
        "action",
        call.name,
        call.row,
        call.row.has("service") ? "service" : "perform_action",
        call.section,
      );
    return;
  }
  for (const step of actionSteps(doc.contents)) {
    const name = actionName(step);
    if (
      !name ||
      step.has("service_template") ||
      (step.has("action") && step.has("service"))
    )
      continue;
    const key = step.has("action") ? "action" : "service";
    if (step.has("data_template")) {
      // Legacy templates can supply the missing keys at runtime.
      if (step.has("data")) collect("action", name, step, key, "data", false);
      collect("action", name, step, key, "data_template", false);
    } else collect("action", name, step, key, "data");
  }
  for (const { scope, platform, row } of platformRows(doc.contents)) {
    if (scope === "trigger" && row.has("trigger") && row.has("platform"))
      continue;
    const key = scope === "trigger" && row.has("platform") ? "platform" : scope;
    const wrapped = platform.includes(".") || usesOptions(scope, row);
    collect(
      scope,
      platform,
      row,
      key,
      wrapped ? "options" : undefined,
      wrapped || !row.has("options"),
    );
  }
}
