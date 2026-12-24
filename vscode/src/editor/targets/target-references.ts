import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";
import { actionName, rows } from "../completion/action-position.ts";
import { automationSlots } from "../automations/automation-rows.ts";
import type { Section } from "../configuration/sections.ts";
import { placeholders } from "../configuration/tags.ts";
import { cardTargets } from "../dashboards/card-targets.ts";
import { safeMaps } from "../dashboards/reference-source.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { TargetKind } from "./target-registry.ts";

export type TargetReference = {
  kind: TargetKind;
  id: string;
  start: number;
  end: number;
  // This document makes the scene or group itself, so it may not exist yet.
  created?: true;
};

export function validTargetId(kind: TargetKind, id: string): boolean {
  if (kind === "entity") return /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id);
  return id !== "all" && id !== "none" && /^[\p{L}\p{M}\p{N}_-]+$/u.test(id);
}

type ReadTarget = (kind: TargetKind, value: unknown) => void;

function target(row: YAMLMap, read: ReadTarget) {
  const block = row.get("target", true);
  if (!isMap(block)) return;
  for (const group of [block, block.get("exclude", true)]) {
    if (!isMap(group)) continue;
    for (const kind of ["entity", "device", "area", "floor", "label"] as const)
      read(kind, group.get(kind + "_id", true));
  }
}

function service(row: YAMLMap, read: ReadTarget) {
  target(row, read);
  read("entity", row.get("entity_id", true));
  const data = row.get("data", true) ?? row.get("service_data", true);
  if (isMap(data)) read("entity", data.get("entity_id", true));
}

const creators: Record<string, [domain: string, field: string]> = {
  "scene.create": ["scene", "scene_id"],
  "group.set": ["group", "object_id"],
};

export function createdEntities(
  text: string,
  root: YAMLMap,
  kind: DocumentKind,
) {
  if (
    kind === "dashboard" ||
    !Object.keys(creators).some((name) => text.includes(name))
  )
    return;
  const entities = new Set<string>();
  for (const [section, row] of automationSlots(root, kind)) {
    const creator = section === "step" && creators[actionName(row) ?? ""];
    if (!creator) continue;
    const [domain, field] = creator;
    const data = row.get("data", true) ?? row.get("service_data", true);
    const id = isMap(data) && data.get(field);
    if (typeof id === "string") entities.add(domain + "." + id);
  }
  return entities;
}

function automation(root: YAMLMap, kind: DocumentKind, read: ReadTarget) {
  if (root.has("use_blueprint")) return;
  for (const [section, row] of automationSlots(root, kind)) {
    if (section === "step") {
      if (actionName(row)) service(row, read);
      else if (row.has("domain") && row.has("type") && row.has("device_id")) {
        read("device", row.get("device_id", true));
        read("entity", row.get("entity_id", true));
      }
    }
    if (section !== "trigger" && section !== "condition") continue;
    const type =
      row.get(section) ?? (section === "trigger" && row.get("platform"));
    if (typeof type !== "string") continue;
    if (/^[a-z0-9_]+\.[a-z0-9_]+$/.test(type)) target(row, read);
    if (type === "device") read("device", row.get("device_id", true));
    if (["state", "numeric_state", "zone", "calendar", "device"].includes(type))
      read("entity", row.get("entity_id", true));
    if (type === "zone") read("entity", row.get("zone", true));
    if (type === "numeric_state") {
      read("entity", row.get("above", true));
      read("entity", row.get("below", true));
    }
  }
}

function visibility(value: unknown, read: ReadTarget) {
  for (const row of rows(value)) {
    const condition = row.get("condition");
    if (condition === "and" || condition === "or" || condition === "not")
      visibility(row.get("conditions", true), read);
    else if (
      !condition ||
      condition === "state" ||
      condition === "numeric_state"
    )
      read("entity", row.get("entity", true));
  }
}

// Only descend through layout slots. Custom cards own their configuration,
// including any fields named "entity", "cards" or "target".
function cards(value: unknown, read: ReadTarget) {
  for (const row of rows(value)) {
    visibility(row.get("visibility", true), read);
    const type = row.get("type");
    if (typeof type === "string" && type.startsWith("custom:")) continue;
    read("entity", row.get("entity", true));
    if (type === "area") read("area", row.get("area", true));
    if (type === "conditional") visibility(row.get("conditions", true), read);
    for (const key of ["entities", "badges"])
      read("entity", row.get(key, true));
    for (const key of ["cards", "card", "elements", "entities", "badges"])
      cards(row.get(key, true), read);
    for (const key of [
      "tap_action",
      "hold_action",
      "double_tap_action",
      "icon_tap_action",
      "icon_hold_action",
      "icon_double_tap_action",
    ]) {
      const action = row.get(key, true);
      if (!isMap(action)) continue;
      const name = action.get("action");
      if (name === "more-info") read("entity", action.get("entity", true));
      if (name === "perform-action" || name === "call-service")
        service(action, read);
    }
  }
}

function dashboard(root: YAMLMap, read: ReadTarget) {
  cardTargets(root, safeMaps(root), read);
  for (const view of rows(root.get("views", true))) {
    read("entity", view.get("badges", true));
    cards(view.get("badges", true), read);
    cards(view.get("cards", true), read);
    const header = view.get("header", true);
    if (isMap(header)) cards(header.get("card", true), read);
    for (const section of rows(view.get("sections", true))) {
      visibility(section.get("visibility", true), read);
      cards(section.get("cards", true), read);
    }
  }
}

export function targetReferences(
  text: string,
  kind: DocumentKind,
): TargetReference[] {
  return scanTargets(text, kind) ?? [];
}

export function configurationTargets(sections: Section[]): TargetReference[] {
  return sections.flatMap(({ kind, text, start }) =>
    (scanTargets(text, kind, true) ?? []).map((ref) => ({
      ...ref,
      start: start + ref.start,
      end: start + ref.end,
    })),
  );
}

// An invalid draft must not be reported as a successful check with no findings.
export function scanTargets(
  text: string,
  kind: DocumentKind,
  configuration = false,
): TargetReference[] | undefined {
  const doc = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
    customTags: configuration ? placeholders : undefined,
  });
  const root = doc.contents;
  if (doc.errors.length || doc.warnings.length || !isMap(root)) return;
  return targetsInMap(text, kind, root);
}

export function targetsInMap(text: string, kind: DocumentKind, root: YAMLMap) {
  const result: TargetReference[] = [];
  const created = createdEntities(text, root, kind);
  function read(kind: TargetKind, value: unknown) {
    for (const item of isSeq(value) ? value.items : [value]) {
      // Replacing an anchor could silently change unrelated aliases.
      if (
        !isScalar(item) ||
        item.anchor ||
        !item.range ||
        typeof item.value !== "string"
      )
        continue;
      const id = item.value;
      if (!validTargetId(kind, id)) continue;
      const [a, b] = item.range;
      const quote =
        item.type === "QUOTE_SINGLE" || item.type === "QUOTE_DOUBLE" ? 1 : 0;
      const start = a + quote;
      const end = b - quote;
      if (text.slice(start, end) === id)
        result.push({
          kind,
          id,
          start,
          end,
          ...(kind === "entity" && created?.has(id) && { created: true }),
        });
    }
  }
  if (kind === "dashboard") dashboard(root, read);
  else automation(root, kind, read);
  return result.sort((a, b) => a.start - b.start);
}
