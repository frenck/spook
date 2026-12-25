import { compareText } from "../../i18n.ts";
import { displayName } from "../../connection/home.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import { combineVisibility, type Visibility } from "./visibility.ts";

export type BlueprintKind = "automation" | "script";
export type BlueprintInput = {
  id: string;
  name: string;
  description?: string;
  required: boolean;
  visible?: Visibility;
  hidden?: boolean;
  selector?: Record<string, unknown>;
  section?: string;
  default?: unknown;
};
export type InstalledBlueprint = {
  path: string;
  name: string;
  description?: string;
  inputs: BlueprintInput[];
};

export function blueprintKind(source: {
  kind?: string;
}): BlueprintKind | undefined {
  if (source.kind === "automation" || source.kind === "script")
    return source.kind;
}

export function selectorType(input: BlueprintInput) {
  if (input.selector) return Object.keys(input.selector)[0];
}

export function selectorConfig(input: BlueprintInput) {
  const type = selectorType(input);
  return type ? input.selector?.[type] : undefined;
}

export function validPath(path: string) {
  return (
    path.endsWith(".yaml") &&
    !/[\\:{}?#%\p{Cc}\p{Cf}]|\$\(/u.test(path) &&
    path
      .split("/")
      .every((part) => part && !part.startsWith(".") && part.trim() === part)
  );
}

function description(value: unknown) {
  return typeof value === "string" && value.trim()
    ? { description: value.trim() }
    : {};
}

export function inputsOf(input: unknown) {
  const inputs = new Map<string, BlueprintInput>();
  function collect(
    group: unknown,
    section?: string,
    parent: Visibility = [],
  ): boolean {
    if (!mapping(group)) return false;
    for (const [id, raw] of Object.entries(group)) {
      if (!/^[\p{L}\p{N}_-]+$/u.test(id) || id === "__proto__") return false;
      const field = raw === null ? {} : raw;
      if (!mapping(field)) return false;
      const name = displayName(field.name, id) || id;
      const visible = combineVisibility(parent, field.visible);
      if (visible === undefined) return false;
      if (Object.hasOwn(field, "input")) {
        if (section || !collect(field.input, name, visible)) return false;
        continue;
      }
      if (inputs.has(id)) return false;
      const hasDefault = Object.hasOwn(field, "default");
      const item: BlueprintInput = {
        id,
        name,
        ...description(field.description),
        required: visible !== false && !visible.length && !hasDefault,
      };
      if (visible === false || visible.length) item.visible = visible;
      if (section) item.section = section;
      if (hasDefault) item.default = field.default;
      if (Object.hasOwn(field, "selector")) {
        if (
          !mapping(field.selector) ||
          Object.keys(field.selector).length !== 1
        )
          return false;
        item.selector = field.selector;
      }
      inputs.set(id, item);
    }
    return true;
  }
  if (collect(input)) return [...inputs.values()];
}

export async function blueprints(
  client: Pick<EditorClient, "request">,
  kind: BlueprintKind,
): Promise<InstalledBlueprint[]> {
  const response = await client.request("blueprint/list", { domain: kind });
  if (!mapping(response)) return [];
  const result: InstalledBlueprint[] = [];
  for (const [path, entry] of Object.entries(response)) {
    if (!validPath(path) || !mapping(entry) || "error" in entry) continue;
    const metadata = entry.metadata;
    if (!mapping(metadata) || metadata.domain !== kind) continue;
    const name = displayName(metadata.name, "");
    if (!name) continue;
    const inputs = inputsOf(metadata.input === undefined ? {} : metadata.input);
    if (inputs)
      result.push({ path, name, ...description(metadata.description), inputs });
  }
  return result.sort(
    (a, b) => compareText(a.name, b.name) || compareText(a.path, b.path),
  );
}

// Two entries with one path cannot both be what the YAML means. Leave such a
// path out instead of guessing.
export function blueprintIndex(installed: InstalledBlueprint[]) {
  const index = new Map<string, InstalledBlueprint>();
  const duplicate = new Set<string>();
  for (const item of installed) {
    if (index.has(item.path)) duplicate.add(item.path);
    index.set(item.path, item);
  }
  for (const path of duplicate) index.delete(path);
  return index;
}
