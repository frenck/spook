import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

import { mapping } from "../../../protocol/values.ts";

type Check = (value: unknown) => boolean;
type Fields = Record<string, Check>;

function fields(value: unknown, checks: Fields) {
  return (
    mapping(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.entries(value).every(
      ([key, item]) => Object.hasOwn(checks, key) && checks[key](item),
    )
  );
}

const flag = (value: unknown) => typeof value === "boolean";
const string = (value: unknown) => typeof value === "string" && !!value.trim();
const strings = (value: unknown) => Array.isArray(value) && value.every(string);
const names = (value: unknown) => string(value) || strings(value);
const entity = { domain: names, device_class: names, integration: string };

function filters(checks: Fields) {
  return (value: unknown) =>
    (Array.isArray(value) ? value : [value]).every((item) =>
      fields(item, checks),
    );
}

function choices(value: unknown) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    (value.every(string) ||
      value.every(
        (item) =>
          mapping(item) &&
          Object.keys(item).length === 2 &&
          string(item.value) &&
          string(item.label),
      ))
  );
}

// Home Assistant still accepts these three legacy keys directly on device.
// Only a filter can constrain the model ID.
const legacyDevice = {
  integration: string,
  manufacturer: string,
  model: string,
};
const device = { ...legacyDevice, model_id: string };
const deviceFilter = filters(device);
const group = { entity: filters(entity), device: deviceFilter, multiple: flag };

const selectors: Record<string, Fields> = {
  area: { ...group, reorder: flag },
  floor: group,
  label: { multiple: flag },
  device: {
    ...legacyDevice,
    entity: filters(entity),
    multiple: flag,
    filter: deviceFilter,
  },
  boolean: {},
  entity: {
    ...entity,
    filter: filters({ ...entity, device: (value) => fields(value, device) }),
    multiple: flag,
    reorder: flag,
    include_entities: strings,
    exclude_entities: strings,
  },
  target: {
    entity: filters(entity),
    device: deviceFilter,
    primary_entities_only: flag,
  },
  select: {
    options: choices,
    multiple: flag,
    custom_value: flag,
    sort: flag,
    mode: (value) => value === "list" || value === "dropdown",
    translation_key: string,
  },
  number: {
    min: Number.isFinite,
    max: Number.isFinite,
    mode: (value) => value === "box" || value === "slider",
    step: (value) =>
      value === "any" ||
      (typeof value === "number" && Number.isFinite(value) && value >= 0.001),
    unit_of_measurement: string,
    translation_key: string,
  },
};

// The surrounding document uses the failsafe schema to preserve identifiers.
// Resolve types only inside small, self-contained selectors, never references.
export function selectorConfig(
  node: unknown,
  text: string,
): Record<string, unknown> | undefined {
  if (!isMap(node) || node.items.length !== 1 || !node.range) return;
  const [start, end] = node.range;
  const key = node.items[0].key;
  if (
    end - start > 16384 ||
    !isScalar(key) ||
    typeof key.value !== "string" ||
    !Object.hasOwn(selectors, key.value)
  )
    return;
  const kind = key.value;
  let unsafe = false;
  visit(node, {
    Node(index, child, path) {
      if (
        path.length > 12 ||
        isAlias(child) ||
        child.tag ||
        child.anchor ||
        (index === "key" && (!isScalar(child) || child.value === "<<")) ||
        ((isMap(child) || isSeq(child)) && child.items.length > 256) ||
        (isScalar(child) &&
          typeof child.value === "string" &&
          (child.value.length > 256 ||
            /[\p{Cc}\p{Cf}]|\{[{%#]|\[\[\[|\$\(/u.test(child.value)))
      ) {
        unsafe = true;
        return visit.BREAK;
      }
    },
  });
  if (unsafe) return;
  const doc = parseDocument(text.slice(start, end), {
    schema: "yaml-1.1",
    resolveKnownTags: false,
    prettyErrors: false,
    logLevel: "error",
    // Home Assistant preserves single-letter y/n strings.
    customTags: (tags) => [
      {
        tag: "tag:yaml.org,2002:str",
        default: true,
        test: /^[yn]$/i,
        resolve: (value: string) => value,
      },
      ...tags,
    ],
  });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return;
  const config = doc.toJS({ maxAliasCount: 0 })[kind] ?? {};
  if (!fields(config, { ...selectors[kind], read_only: flag })) return;
  if (kind === "area" && config.reorder && !config.multiple) return;
  if (kind === "select" && !config.options) return;
  if (
    kind === "number" &&
    (config.min > config.max ||
      (config.mode === "slider" &&
        (config.min === undefined || config.max === undefined)))
  )
    return;
  return { [kind]: config };
}
