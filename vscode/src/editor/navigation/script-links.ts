import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  LineCounter,
  type YAMLMap,
} from "yaml";
import {
  actionName,
  actionSteps,
  rows,
} from "../completion/action-position.ts";

export type ScriptLink = {
  id: string;
  definition: boolean;
  start: number;
  end: number;
};

// These actions operate on scripts. Their names are not direct script calls.
const controls = new Set([
  "script.turn_on",
  "script.turn_off",
  "script.toggle",
  "script.reload",
]);

export function scriptLinks(
  text: string,
  domain?: string,
  lines?: LineCounter,
): ScriptLink[] {
  if (domain && domain !== "script" && domain !== "automation") return [];
  if (domain !== "script" && !text.includes("script")) return [];
  const doc = parseDocument(text, {
    lineCounter: lines,
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  if (doc.errors.length) return [];
  const links: ScriptLink[] = [];

  function record(node: unknown, definition = false) {
    if (
      !isScalar(node) ||
      node.tag ||
      !node.range ||
      typeof node.value !== "string"
    )
      return;
    const id = definition ? "script." + node.value : node.value;
    if (!/^script\.[a-z0-9_]+$/.test(id)) return;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = node.range[0] + quote;
    const end = node.range[1] - quote;
    if (text.slice(start, end) === node.value)
      links.push({ id, definition, start, end });
  }

  function calls(root: YAMLMap) {
    if (root.tag || root.has("use_blueprint")) return;
    for (const step of actionSteps(root)) {
      if (step.tag || (step.has("action") && step.has("service"))) continue;
      const name = actionName(step);
      const action = step.get(step.has("action") ? "action" : "service", true);
      if (!name || !isScalar(action) || action.tag) continue;
      if (!controls.has(name)) {
        record(action);
        continue;
      }
      if (name === "script.reload") continue;
      for (const owner of [
        step,
        step.get("target", true),
        step.get("data", true),
      ]) {
        if (!isMap(owner) || owner.tag) continue;
        const ids = owner.get("entity_id", true);
        if (isSeq(ids) && !ids.tag) {
          for (const id of ids.items) record(id);
        } else record(ids);
      }
    }
  }

  function scripts(root: unknown, single = false) {
    if (!isMap(root) || root.tag) return;
    // An included file may be one script body rather than a dictionary.
    const sequence = root.get("sequence", true);
    if (single && sequence && !(isMap(sequence) && sequence.has("sequence"))) {
      calls(root);
      return;
    }
    for (const { key, value } of root.items) {
      if (isScalar(value) && value.tag === "!include") record(key, true);
      if (
        !isMap(value) ||
        value.tag ||
        !(value.has("sequence") || value.has("use_blueprint"))
      )
        continue;
      record(key, true);
      calls(value);
    }
  }

  function configuration(root: unknown) {
    if (!isMap(root) || root.tag) return;
    for (const { key, value } of root.items) {
      if (!isScalar(key) || key.tag) continue;
      const kind = String(key.value).split(" ")[0];
      if (kind === "script") scripts(value);
      if (kind === "automation") for (const row of rows(value)) calls(row);
    }
  }

  if (domain === "script") scripts(doc.contents, true);
  else if (domain === "automation") {
    for (const row of rows(doc.contents)) calls(row);
  } else if (isMap(doc.contents)) {
    configuration(doc.contents);
    const home = doc.contents.get("homeassistant", true);
    const packages = isMap(home) && home.get("packages", true);
    if (isMap(packages))
      for (const pair of packages.items) configuration(pair.value);
  }
  return links.sort((a, b) => a.start - b.start);
}

// Cache coordinates, never the source YAML. Edits invalidate only the changed file.
export function scriptIndex(text: string, domain?: string) {
  const lines = new LineCounter();
  return scriptLinks(text, domain, lines).map((item) => ({
    ...item,
    from: lines.linePos(item.start),
    to: lines.linePos(item.end),
  }));
}

type IndexedLink = ReturnType<typeof scriptIndex>[number];
type Position = { line: number; col: number };
type Hit = {
  path: string;
  start: Position;
  end: Position;
  definition: boolean;
};

export function scriptNavigation() {
  const files = new Map<string, IndexedLink[]>();
  const hits = new Map<string, Hit[]>();
  function record(id: string, hit: Hit) {
    const group = hits.get(id);
    if (group) group.push(hit);
    else hits.set(id, [hit]);
  }
  function add(path: string, entries: IndexedLink[]) {
    files.set(path, entries);
    for (const { id, definition, from, to } of entries)
      record(id, { path, start: from, end: to, definition });
  }
  // With !include_dir_named the filename supplies the key.
  function named(path: string) {
    const match = /(?:^|\/)([a-z0-9_]+)\.yaml$/.exec(path);
    if (!match) return;
    const top = { line: 1, col: 1 };
    record("script." + match[1], {
      path,
      start: top,
      end: top,
      definition: true,
    });
  }
  function locations(
    path: string,
    offset: number,
    mode: "definition" | "references" | "all",
  ) {
    const source = files
      .get(path)
      ?.find((item) => item.start <= offset && offset <= item.end);
    if (!source || (mode === "definition" && source.definition)) return [];
    return (hits.get(source.id) ?? []).flatMap(({ definition, ...location }) =>
      mode === "all" || definition === (mode === "definition")
        ? [location]
        : [],
    );
  }
  return { add, named, locations };
}
