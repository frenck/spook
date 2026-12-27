import { isMap, isScalar, isSeq, visit, type YAMLMap } from "yaml";

import {
  actionName,
  actionSteps,
  platformRows,
} from "../automations/automation-rows.ts";
import {
  sectionYaml,
  type ValidationSection,
} from "../configuration/sections.ts";
import { dashboardCalls } from "../dashboards/dashboard-calls.ts";
import type { Scope } from "../home/platform-data.ts";
import { parseYaml, type YamlDocument } from "../yaml/parse.ts";
import { inputKey } from "./input-schema.ts";
import { quoteOf } from "./quote.ts";
import { common, usesOptions } from "./required-fields.ts";

export type Search = {
  mode: "all" | "keys";
  // Only what is at this place.
  offset?: number;
};

type Literal = {
  field: string;
  index?: number;
  value: number | string;
  quote: string;
  start: number;
  end: number;
};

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
type Group = {
  scope: Source;
  name: string;
  inputs: Literal[];
  keys: Key[];
  sites: Site[];
};

// Bound background requests even when a large draft contains many actions.
const maxPerScope = 16;

// What is written for every action, trigger and condition that the home gets a
// question about. All sections of a file share the same limit.
export class InputGroups {
  private readonly groups = new Map<string, Group>();
  private readonly counts = { action: 0, trigger: 0, condition: 0 };

  hasRoom(scope: Source, name: string) {
    return (
      this.groups.has(scope + ":" + name) || this.counts[scope] < maxPerScope
    );
  }

  of(scope: Source, name: string) {
    const id = scope + ":" + name;
    let group = this.groups.get(id);
    if (!group) {
      group = { scope, name, inputs: [], keys: [], sites: [] };
      this.groups.set(id, group);
      this.counts[scope]++;
    }
    return group;
  }

  all() {
    return [...this.groups.values()];
  }
}

type Call = {
  scope: Source;
  name: string;
  row: YAMLMap;
  // The key that says which one it is.
  discriminator: string;
  // The key that its fields are below, when it has one.
  section?: string;
  checkRequired?: boolean;
};

export function literalInputs(
  source: string | ValidationSection,
  groups: InputGroups,
  { mode, offset }: Search,
  // Of a whole draft, when the caller has it already.
  tree?: YamlDocument,
) {
  const local = typeof source !== "string";
  const text = local ? source.text : source;
  const base = local ? source.start : 0;
  const doc = local ? sectionYaml(source) : (tree ?? parseYaml(text));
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

  function collect({
    scope,
    name,
    row,
    discriminator,
    section,
    checkRequired = true,
  }: Call) {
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
    if (!groups.hasRoom(scope, name)) return;
    const existing = new Map<string, number>();
    if (checkRequired) {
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
          groups.of(scope, name).sites.push({ start, end, existing: names });
      }
    }
    for (const { key, value } of pairs) {
      if (!isScalar(key) || typeof key.value !== "string") continue;
      if (classic && scope !== "action" && common[scope].has(key.value))
        continue;
      if (key.range && !key.anchor && !key.tag && inputKey(key.value)) {
        existing.set(key.value, key.range[0] + base);
        const [start, end] = key.range;
        const raw = text.slice(start, end);
        const quote = raw[0] === "'" || raw[0] === '"' ? raw[0] : "";
        if (
          raw === quote + key.value + quote &&
          (offset === undefined ||
            (offset >= base + start && offset <= base + end))
        )
          groups.of(scope, name).keys.push({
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
        groups.of(scope, name).inputs.push({
          field: key.value,
          index: isSeq(value) ? index : undefined,
          value: item.value,
          quote: quoteOf(item),
          start,
          end,
        });
      }
    }
  }
  if (local ? source.kind === "dashboard" : doc.contents.has("views")) {
    for (const { name, row, section } of dashboardCalls(doc.contents))
      collect({
        scope: "action",
        name,
        row,
        discriminator: row.has("service") ? "service" : "perform_action",
        section,
      });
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
    const discriminator = step.has("action") ? "action" : "service";
    const call: Call = { scope: "action", name, row: step, discriminator };
    if (step.has("data_template")) {
      // Legacy templates can supply the missing keys at runtime.
      if (step.has("data"))
        collect({ ...call, section: "data", checkRequired: false });
      collect({ ...call, section: "data_template", checkRequired: false });
    } else collect({ ...call, section: "data" });
  }
  for (const { scope, platform, row } of platformRows(doc.contents)) {
    if (scope === "trigger" && row.has("trigger") && row.has("platform"))
      continue;
    const wrapped = platform.includes(".") || usesOptions(scope, row);
    collect({
      scope,
      name: platform,
      row,
      discriminator:
        scope === "trigger" && row.has("platform") ? "platform" : scope,
      section: wrapped ? "options" : undefined,
      checkRequired: wrapped || !row.has("options"),
    });
  }
}
