import { displayName } from "../../connection/home.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";

export type BlueprintKind = "automation" | "script";
export type BlueprintInput = {
  id: string;
  name: string;
  description?: string;
  required: boolean;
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

function validPath(path: string) {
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

function inputsOf(input: unknown) {
  const inputs = new Map<string, BlueprintInput>();
  function collect(group: unknown, section?: string, visible = true): boolean {
    if (!mapping(group)) return false;
    for (const [id, raw] of Object.entries(group)) {
      if (!/^[\p{L}\p{N}_-]+$/u.test(id) || id === "__proto__") return false;
      const field = raw === null ? {} : raw;
      if (!mapping(field)) return false;
      const name = displayName(field.name, id) || id;
      // Home Assistant fills in hidden inputs. Conditional visibility depends
      // on values that the user may not have supplied yet.
      const alwaysVisible =
        visible && (!Object.hasOwn(field, "visible") || field.visible === true);
      if (Object.hasOwn(field, "input")) {
        if (section || !collect(field.input, name, alwaysVisible)) return false;
        continue;
      }
      if (inputs.has(id)) return false;
      const hasDefault = Object.hasOwn(field, "default");
      const item: BlueprintInput = {
        id,
        name,
        ...description(field.description),
        required: alwaysVisible && !hasDefault,
      };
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
    (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
  );
}
