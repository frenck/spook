import type { TargetKind } from "../../targets/target-registry.ts";
import { activeParameter, type Callable } from "../template-functions.ts";

type Call = Pick<Callable, "name" | "kind"> & {
  index: number;
  keyword?: string;
  used: string[];
};

// The first parameter of built-ins when a home has no signature metadata.
// Filters and tests receive this argument from the piped expression.
const first = new Map([
  ["states", "entity_id"],
  ["state_attr", "entity_id"],
  ["is_state", "entity_id"],
  ["is_state_attr", "entity_id"],
  ["has_value", "entity_id"],
  ["is_hidden_entity", "entity_id"],
  ["entity_name", "entity_id"],
  ["config_entry_id", "entity_id"],
  ["device_entities", "_device_id"],
  ["device_id", "entity_id_or_device_name"],
  ["device_name", "lookup_value"],
  ["device_attr", "device_or_entity_id"],
  ["is_device_attr", "device_or_entity_id"],
  ["area_id", "lookup_value"],
  ["area_name", "lookup_value"],
  ["area_entities", "area_id_or_name"],
  ["area_devices", "area_id_or_name"],
  ["floor_id", "lookup_value"],
  ["floor_name", "lookup_value"],
  ["floor_areas", "floor_id_or_name"],
  ["floor_entities", "floor_id_or_name"],
  ["labels", "lookup_value"],
  ["label_name", "lookup_value"],
  ["label_description", "lookup_value"],
  ["label_areas", "label_id_or_name"],
  ["label_devices", "label_id_or_name"],
  ["label_entities", "label_id_or_name"],
]);

function parameterKinds(helper: string, name: string): TargetKind[] {
  switch (name) {
    case "entity_id":
    case "entity_id_or_device_name":
      return ["entity"];
    case "_device_id":
    case "device_id":
      return ["device"];
    case "device_or_entity_id":
      return ["device", "entity"];
    case "area_id":
    case "area_id_or_name":
      return ["area"];
    case "floor_id":
    case "floor_id_or_name":
      return ["floor"];
    case "label_id":
    case "label_id_or_name":
      return ["label"];
    case "lookup_value":
      // resolve_area_id accepts area names and aliases, but not area IDs.
      switch (helper) {
        case "device_name":
        case "area_id":
        case "floor_id":
          return ["device", "entity"];
        case "area_name":
        case "labels":
          return ["area", "device", "entity"];
        case "floor_name":
          return ["floor", "device", "entity"];
        case "label_name":
        case "label_description":
          return ["label"];
      }
  }
  return [];
}

export function targetKinds(call: Call, catalog: Callable[]): TargetKind[] {
  const { name, kind, keyword, used, index } = call;
  if (keyword ? used.includes(keyword) : used.length) return [];
  const fn = catalog.find(
    (entry) => entry.kind === kind && entry.name === name,
  );
  const expand = name === "expand" && kind !== "test" && !keyword;
  if (fn?.parameters) {
    // Spook's signatures already omit the piped value for filters and tests.
    const position = activeParameter(fn, call);
    const param = fn.parameters[position];
    if (!param || param.kind === "kwargs") return [];
    if (param.kind === "args") return expand ? ["entity"] : [];
    if (keyword ? position < index - used.length : param.kind === "keyword")
      return [];
    return parameterKinds(name, param.name);
  }

  if (expand) return ["entity"];
  const param = first.get(name);
  if (
    !param ||
    kind !== "function" ||
    index !== 0 ||
    (keyword && keyword !== param)
  )
    return [];
  return parameterKinds(name, param);
}
