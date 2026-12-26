import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";

// Inspect only the path to the name. Never materialize the document, resolve
// aliases, or follow tags such as !secret and !include.
function literal(node: unknown): string | undefined {
  if (!isScalar(node) || node.tag || typeof node.value !== "string") {
    return undefined;
  }
  // YAML 1.1 and 1.2 disagree on these unquoted booleans.
  if (node.type === "PLAIN" && /^(yes|no|on|off)$/i.test(node.value)) {
    return undefined;
  }
  return node.value;
}

function mapping(node: unknown): node is YAMLMap {
  if (!isMap(node) || node.tag) return false;
  return node.items.every(({ key }) => {
    const name = literal(key);
    return name !== undefined && name !== "<<" && !name.includes("$");
  });
}

function substitute(name: string, substitutions: unknown): string | undefined {
  if (!name.includes("$")) return name;
  if (!mapping(substitutions)) return undefined;

  // Only one pass over local literals. Nested expressions and unresolved
  // tokens cannot match the final node name.
  let result = "";
  let offset = 0;
  for (const match of name.matchAll(
    /\$(?:\{([a-zA-Z_]\w*)\}|([a-zA-Z_]\w*))/g,
  )) {
    const value = literal(substitutions.get(match[1] ?? match[2], true));
    if (value === undefined || value.length > 31) return undefined;
    result += name.slice(offset, match.index) + value;
    if (result.length > 31) return undefined;
    offset = match.index + match[0].length;
  }
  return result + name.slice(offset);
}

export const nodeNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,29}[a-z0-9])?$/;

/** Return a node name only when this file alone establishes its identity. */
export function nodeName(text: string): string | undefined {
  try {
    const document = parseDocument(text, {
      prettyErrors: false,
      resolveKnownTags: false,
    });
    const root = document.contents;
    if (document.errors.length || !mapping(root) || root.has("packages")) {
      return undefined;
    }
    const config = root.get("esphome", true);
    if (!mapping(config)) return undefined;
    if (config.has("name_add_mac_suffix")) {
      const suffix = config.get("name_add_mac_suffix", true);
      if (!isScalar(suffix) || suffix.tag || suffix.value !== false) {
        return undefined;
      }
    }

    const name = literal(config.get("name", true));
    if (!name) return undefined;
    const resolved = substitute(name, root.get("substitutions", true));
    return resolved && nodeNamePattern.test(resolved) ? resolved : undefined;
  } catch {
    // Incomplete or excessively nested YAML can fail while editing.
    return undefined;
  }
}
