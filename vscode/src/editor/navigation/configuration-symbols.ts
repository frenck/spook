import {
  LineCounter,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  type Node,
} from "yaml";

import { collectScriptLinks } from "./script-links.ts";

export type ConfigurationSymbol = {
  kind: "automation" | "script";
  name: string;
  id?: string;
  line: number;
  column: number;
  start: number;
  end: number;
};

function literal(node: unknown) {
  if (
    !isScalar(node) ||
    node.tag ||
    typeof node.value !== "string" ||
    !node.value.trim() ||
    /\{[{%#]|[\p{Cc}\p{Cf}]/u.test(node.value)
  )
    return;
  return node.value;
}

function scriptId(key?: string) {
  if (key && /^[a-z0-9_]+$/.test(key)) return "script." + key;
}

export function configurationIndex(
  text: string,
  domain: string | undefined,
  path: string,
  named: boolean,
) {
  const lines = new LineCounter();
  const references = collectScriptLinks(text, lines);
  const symbols: ConfigurationSymbol[] = [];
  const result = { symbols, scripts: references.links, lines };
  if (domain && domain !== "automation" && domain !== "script") return result;
  if (!domain && !/automation|script/.test(text)) return result;
  // IDs such as 0012 are strings. Never resolve a reference to find a label.
  const doc = parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    lineCounter: lines,
    prettyErrors: false,
    logLevel: "error",
  });
  if (doc.errors.length) return result;
  function add(
    kind: ConfigurationSymbol["kind"],
    row: unknown,
    key?: Node,
    filename?: string,
  ) {
    const body = isMap(row) && !row.tag ? row : undefined;
    if (!body && !(key && isScalar(row) && row.tag === "!include")) return;
    const alias = body?.get("alias", true);
    const identifier = body?.get("id", true);
    const id =
      kind === "script"
        ? scriptId(key ? literal(key) : filename)
        : literal(identifier);
    if (key && !id) return;
    if (key) references.record(key, true);
    if (body) references.calls(body);
    const title = literal(alias);
    const name = title?.trim() || id;
    const location =
      title && isScalar(alias)
        ? alias
        : (key ?? (id && isScalar(identifier) ? identifier : body));
    if (!name || !location?.range || !isNode(row) || !row.range) return;
    const start = key?.range?.[0] ?? row.range[0];
    let end = row.range[1];
    while (end > start && /\s/.test(text[end - 1])) end--;
    const { line, col } = lines.linePos(location.range[0]);
    symbols.push({
      kind,
      name,
      ...(id && { id }),
      line: line - 1,
      column: col - 1,
      start,
      end,
    });
  }

  function automations(node: unknown) {
    if (isSeq(node) && !node.tag) {
      for (const row of node.items) add("automation", row);
    } else add("automation", node);
  }

  function scripts(node: unknown, included = false) {
    if (!isMap(node) || node.tag) return;
    const sequence = node.get("sequence", true);
    const blueprint = node.get("use_blueprint", true);
    if (
      included &&
      (named ||
        isScalar(node.get("alias", true)) ||
        isSeq(sequence) ||
        (isMap(sequence) && !sequence.has("sequence")) ||
        (isMap(blueprint) && blueprint.has("path")))
    ) {
      add(
        "script",
        node,
        undefined,
        named
          ? path
              .split("/")
              .at(-1)
              ?.replace(/\.ya?ml$/, "")
          : undefined,
      );
      return;
    }
    for (const { key, value } of node.items) {
      if (
        isScalar(key) &&
        (!isMap(value) || value.has("sequence") || value.has("use_blueprint"))
      )
        add("script", value, key);
    }
  }

  function configuration(node: unknown) {
    if (!isMap(node) || node.tag) return;
    for (const { key, value } of node.items) {
      const kind = literal(key)?.split(" ")[0];
      if (kind === "automation") automations(value);
      if (kind === "script") scripts(value);
    }
  }

  const root = doc.contents;
  if (domain === "automation") automations(root);
  else if (domain === "script") scripts(root, true);
  else if (isMap(root) && !root.tag) {
    configuration(root);
    const home = root.get("homeassistant", true);
    const packages = isMap(home) && !home.tag && home.get("packages", true);
    if (isMap(packages) && !packages.tag) {
      for (const { value } of packages.items) configuration(value);
    }
  }
  return result;
}
