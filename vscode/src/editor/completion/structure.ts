import { mapping } from "../../protocol/values.ts";
import { selectorSnippet } from "../configuration/blueprints/selector-snippets.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import type { StructurePosition } from "./structure-position.ts";

type Structure = {
  automation: string[];
  script: string[];
  field: string[];
  selectors: Map<string, string[]>;
  repeat: string[];
  choose: string[];
  modes: string[];
  actions: Map<string, string[]>;
};

type Suggestion = {
  key: string;
  snippet: string;
  suggest: boolean;
};

// Only identifiers enter snippet text. The connected home supplies the
// vocabulary, while the editor owns indentation and tab stops.
function names(value: unknown): string[] {
  return Array.isArray(value)
    ? [
        ...new Set(
          value.filter(
            (key): key is string =>
              typeof key === "string" && /^[a-z_][a-z0-9_]*$/.test(key),
          ),
        ),
      ]
    : [];
}

function groups(value: unknown) {
  const result = new Map<string, string[]>();
  if (mapping(value))
    for (const key of names(Object.keys(value))) {
      if (Array.isArray(value[key])) result.set(key, names(value[key]));
    }
  return result;
}

export function structureCatalog(value: unknown): Structure | undefined {
  if (!mapping(value) || !mapping(value.actions)) return;
  return {
    actions: groups(value.actions),
    field: names(value.field),
    selectors: groups(value.selectors),
    automation: names(value.automation),
    script: names(value.script),
    repeat: names(value.repeat),
    choose: names(value.choose),
    modes: names(value.modes),
  };
}

function candidates(
  catalog: Structure,
  kind: Exclude<DocumentKind, "dashboard" | "scene">,
  position: StructurePosition,
) {
  const { section, existing } = position;
  switch (section) {
    case "mode":
      return catalog.modes;
    case "field":
      return catalog.field;
    case "selector":
      return existing.length ? [] : [...catalog.selectors.keys()];
    case "settings":
      return catalog.selectors.get(position.selector ?? "") ?? [];
    case "root":
      return catalog[kind];
    case "branch":
      return catalog.choose;
    case "repeat": {
      const hasControl = catalog.repeat.some(
        (key) => key !== "sequence" && existing.includes(key),
      );
      return catalog.repeat.filter((key) => !hasControl || key === "sequence");
    }
    case "trigger":
      return existing.includes("platform") ? [] : ["trigger"];
    case "condition":
      return ["condition"];
    case "step": {
      const primary = existing.find(
        (key) =>
          catalog.actions.has(key) ||
          key === "service" ||
          key === "service_template",
      );
      if (primary)
        return (
          catalog.actions.get(
            catalog.actions.has(primary) ? primary : "action",
          ) ?? []
        );
      return [...catalog.actions.keys()].filter((key) =>
        existing.every((sibling) =>
          catalog.actions.get(key)?.includes(sibling),
        ),
      );
    }
  }
}

function insert(
  key: string,
  position: StructurePosition,
  catalog: Structure,
): Suggestion {
  const { indent, existing, section } = position;
  if (position.hasValue || section === "mode")
    return { key, snippet: key, suggest: false };
  const line = "\n" + " ".repeat(indent);
  const child = line + "  ";
  const simple = (value: string, suggest = false) => ({
    key,
    snippet: key + ": " + value,
    suggest,
  });
  const block = (value: string, suggest = true) => ({
    key,
    snippet: key + ":" + child + value,
    suggest,
  });
  if (position.comment) return simple("$0");
  if (section === "settings") {
    const { text, suggest } = selectorSnippet(position.selector, key, indent);
    return { key, snippet: text, suggest };
  }
  if (section === "selector") {
    const settings = catalog.selectors.get(key);
    return settings?.some((name) => name !== "read_only")
      ? block("$0")
      : simple("{}$0");
  }
  if (section === "field")
    return key === "selector" ? block("$0") : simple("$0");
  switch (key) {
    case "triggers":
    case "wait_for_trigger":
      return block("- trigger: $0");
    case "conditions":
    case "while":
    case "until":
    case "and":
    case "or":
    case "not":
      return block("- condition: $0");
    case "if":
      return block(
        existing.includes("then")
          ? "- condition: $0"
          : "- condition: $1" + line + "then:" + child + "- $0",
      );
    case "choose":
      return block(
        "- conditions:" +
          child +
          "    - condition: $1" +
          child +
          "  sequence:" +
          child +
          "    - $0",
      );
    case "repeat":
      return block("$1" + child + "sequence:" + child + "  - $0");
    case "actions":
    case "sequence":
    case "then":
    case "else":
    case "default":
    case "parallel":
    case "for_each":
      return block("- $0", key !== "for_each");
    case "target":
    case "data":
      return block("$0");
    case "variables":
    case "trigger_variables":
      return block("${1:name}: $0", false);
    case "fields":
      return block("${1:name}:" + child + "  $0", false);
    case "wait_template":
      return simple('"{{ $0 }}"');
    case "action":
    case "condition":
    case "trigger":
    case "mode":
      return simple("$0", true);
    default:
      return simple("$0");
  }
}

export function structureSuggestions(
  catalog: Structure | undefined,
  kind: DocumentKind,
  position: StructurePosition,
): Suggestion[] {
  if (!catalog || kind === "dashboard" || kind === "scene") return [];
  const used = new Set(position.existing);
  if (position.section === "root") {
    for (const key of ["trigger", "condition", "action"])
      if (used.has(key)) used.add(key + "s");
  }
  return candidates(catalog, kind, position)
    .filter((key) => position.section === "mode" || !used.has(key))
    .map((key) => insert(key, position, catalog));
}
