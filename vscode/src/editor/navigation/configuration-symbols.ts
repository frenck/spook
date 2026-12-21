import {
  conventions,
  observeDefinition,
} from "../configuration/conventions.ts";
import { integrationMaps } from "../configuration/package-scope.ts";
import {
  LineCounter,
  isMap,
  isPair,
  visit,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  type Node,
} from "yaml";

import { parsedSections, sectionMapping } from "../configuration/sections.ts";
import { referenceRoles, rolesInMap } from "../search/reference-roles.ts";
import { entityTokens } from "../search/search-matches.ts";
import { collectScriptLinks } from "./script-links.ts";

const entityFields = new Set([
  "entity",
  "entities",
  "above",
  "below",
  "zone",
  "source",
  "media_player",
  "camera_image",
  "weather_entity",
  "person",
]);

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
  const entities: EntityLink[] = [];
  const patterns = conventions();
  const notificationScripts = new Set<number>();
  const roles = new Map<number, string>();
  const result = {
    roles,
    scriptLayout: undefined as "single" | "keyed" | undefined,
    symbols,
    scripts: references.links,
    lines,
    entities,
    patterns,
    notificationScripts,
  };
  const flow =
    domain && domain !== "packages" && domain !== "homeassistant"
      ? domain === "automation" || domain === "script"
      : domain === "packages" || /automation|script|packages/.test(text);
  if (!flow && !/[a-z0-9_]\.[a-z0-9_]/.test(text)) return result;
  // IDs such as 0012 are strings. Never resolve a reference to find a label.
  const doc = parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    lineCounter: lines,
    prettyErrors: false,
    logLevel: "error",
  });
  if (doc.errors.length) return result;
  collectEntities(doc, text, entities);
  // Store offsets and labels only. Reuse the syntax tree while it is live.
  // A tag elsewhere in a package must not suppress a valid sibling section.
  if (
    entities.length &&
    domain === "dashboard" &&
    isMap(doc.contents) &&
    !doc.warnings.length
  )
    result.roles = rolesInMap(text, "dashboard", doc.contents);
  if (!flow) return result;
  if (entities.length) {
    for (const part of parsedSections(text, domain, doc)) {
      const row = sectionMapping(part);
      if (!row) continue;
      if (doc.warnings.length) {
        for (const [offset, label] of referenceRoles(part.text, part.kind))
          roles.set(part.start + offset, label);
      } else {
        for (const [offset, label] of rolesInMap(text, part.kind, row))
          roles.set(offset, label);
      }
    }
  }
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
    const notifies = body && references.calls(body);
    const title = literal(alias);
    if (
      body &&
      !body.has("blueprint") &&
      !body.has("<<") &&
      (body.has("use_blueprint") ||
        (kind === "script"
          ? body.has("sequence")
          : body.has("actions") || body.has("action")))
    )
      observeDefinition(patterns, kind, body, id, title);
    const name = title?.trim() || id;
    const location =
      title && isScalar(alias)
        ? alias
        : (key ?? (id && isScalar(identifier) ? identifier : body));
    if (!name || !location?.range || !isNode(row) || !row.range) return;
    const start = key?.range?.[0] ?? row.range[0];
    if (kind === "script" && notifies) notificationScripts.add(start);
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
      result.scriptLayout = "single";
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
    if (included) result.scriptLayout = "keyed";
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
  else
    for (const map of integrationMaps(root, domain)) {
      if (map !== root) patterns.inlinePackages++;
      configuration(map);
    }
  return result;
}

type EntityLink = { id: string; start: number; template?: boolean };

// Keep raw offsets through block strings and escaped YAML quotes. A missing
// delimiter ends the scan rather than repeatedly searching the same suffix.
function* templateEntities(raw: string, base: number): Generator<EntityLink> {
  const opening = /\{[#{%]/g;
  let match;
  while ((match = opening.exec(raw))) {
    const start = opening.lastIndex;
    const tag = match[0][1];
    const end = raw.indexOf(tag === "{" ? "}}" : tag + "}", start);
    if (end < 0) return;
    opening.lastIndex = end + 2;
    if (tag === "#") continue;
    const source = raw.slice(start, end);
    for (const { id, offset } of entityTokens(source)) {
      const quote = source[offset - 1];
      const tail = offset + id.length;
      const escaped = source[tail] === "\\";
      const quoted =
        (quote === "'" || quote === '"') &&
        source[tail + Number(escaped)] === quote &&
        !/^[\\'"]*\s*[~+]/.test(source.slice(tail)) &&
        !/[~+]\s*[\\'"]*$/.test(source.slice(Math.max(0, offset - 16), offset));
      if (quoted || source.startsWith("states.", offset - 7))
        yield { id, start: base + start + offset };
    }
  }
}

function collectEntities(
  doc: ReturnType<typeof parseDocument>,
  text: string,
  entities: EntityLink[],
) {
  visit(doc, {
    Collection(_, node) {
      if (node.tag || node.anchor) return visit.SKIP;
    },
    Scalar(key, node, parents) {
      if (
        node.tag ||
        node.anchor ||
        !node.range ||
        typeof node.value !== "string"
      )
        return;
      let [start, end] = node.range;
      if (node.type === "BLOCK_FOLDED" || node.type === "BLOCK_LITERAL") {
        const newline = text.indexOf("\n", start);
        if (newline < 0 || newline >= end) return;
        start = newline + 1;
      }
      const raw = text.slice(start, end);
      if (!raw.includes(".")) return;
      if (key !== "key" && /\{[\{%]/.test(raw)) {
        for (const ref of templateEntities(raw, start))
          entities.push({ ...ref, template: true });
        return;
      }
      const parent = parents.at(-1);
      const pair = isSeq(parent) ? parents.at(-2) : parent;
      const field =
        isPair(pair) && isScalar(pair.key) ? pair.key.value : undefined;
      if (
        key !== "key" &&
        !entityFields.has(String(field)) &&
        !/(?:^|_)entity_id$/.test(String(field))
      )
        return;
      const id = node.value;
      // Older configurations can put several IDs in a single scalar.
      if (field === "entity_id" && id.includes(",") && !isSeq(parent)) {
        const ids = id.split(",").map((part) => part.trim());
        if (!ids.every((part) => /^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/.test(part)))
          return;
        let offset = 0;
        for (const part of ids) {
          const index = raw.indexOf(part, offset);
          if (index < 0) return;
          entities.push({ id: part, start: start + index });
          offset = index + part.length;
        }
        return;
      }
      if (!/^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/.test(id)) return;
      const index = raw.indexOf(id);
      if (index >= 0) entities.push({ id, start: start + index });
    },
  });
}
