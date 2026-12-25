import type { TextDocument } from "vscode";
import { isMap, isScalar, isSeq, visit, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { rows } from "../automations/automation-rows.ts";
import { lineStart } from "../yaml/lines.ts";
import { parseYaml, type YamlDocument } from "../yaml/parse.ts";
import { integrationMaps, sectionDomain } from "./package-scope.ts";
import { placeholders } from "./tags.ts";

type Kind = "automation" | "script";
export type Section = { kind: Kind; start: number; end: number; text: string };

export type ValidationSection = Omit<Section, "kind"> & {
  kind: Kind | "dashboard";
};

// Whether this is a script, and not a mapping with a script behind every ID. A
// script can have "sequence" as its ID, which then holds one of its own.
export function isOneScript(map: YAMLMap) {
  const sequence = map.get("sequence", true);
  const instance = map.get("use_blueprint", true);
  return (
    isScalar(map.get("alias", true)) ||
    isSeq(sequence) ||
    (isMap(sequence) && !sequence.has("sequence")) ||
    (isMap(instance) && instance.has("path"))
  );
}

// The same for a script that is still being typed, or a blueprint of one.
function* scripts(value: unknown): Generator<YAMLMap> {
  if (!isMap(value)) return;
  const sequence = value.get("sequence", true);
  const blueprint = value.get("blueprint", true);
  if (
    isOneScript(value) ||
    (sequence && !isMap(sequence)) ||
    (isMap(blueprint) && blueprint.get("domain") === "script")
  ) {
    yield value;
    return;
  }
  for (const pair of value.items) if (isMap(pair.value)) yield pair.value;
}

// Keep the original columns, including the indentation of a list item.
// A position in the projected document maps back by adding start.
export function sections(text: string, domain: string | undefined): Section[] {
  return parsedSections(text, domain, parseYaml(text));
}

export type ConfigurationDocument = Pick<TextDocument, "version" | "getText">;

// Share one read-only syntax tree between diagnostics and cursor providers.
// The same file can acquire a different domain when its parent include changes.
export function cachedAnalysis<T>(
  analyze: (doc: ConfigurationDocument, domain?: string) => T,
) {
  const cache = new WeakMap<
    ConfigurationDocument,
    { version: number; domain?: string; value: T }
  >();
  return (doc: ConfigurationDocument, domain?: string): T => {
    const entry = cache.get(doc);
    if (entry && entry.version === doc.version && entry.domain === domain)
      return entry.value;
    const value = analyze(doc, domain);
    cache.set(doc, { version: doc.version, domain, value });
    return value;
  };
}

export const configurationYaml: (doc: ConfigurationDocument) => YamlDocument =
  cachedAnalysis((doc) => parseYaml(doc.getText()));

// A field name that is being typed is a key already. Any other mistake can give
// everything around it another meaning.
export function isUnreadable({ errors }: YamlDocument, text: string) {
  return errors.some(
    ({ code, pos }) =>
      code !== "MISSING_CHAR" || !/^[a-zA-Z0-9_]+$/.test(text.slice(...pos)),
  );
}

// The last sections of a document that could be read.
const lastSections = new WeakMap<ConfigurationDocument, Section[]>();

export const documentSections = cachedAnalysis((doc, domain) => {
  const found = parsedSections(doc.getText(), domain, configurationYaml(doc));

  // Half typed YAML has no sections for a moment. What was known still counts
  // when it can be read again.
  if (!found.length) return found;

  keepTrees(lastSections.get(doc) ?? [], found);
  lastSections.set(doc, found);
  return found;
});

// Read each section once, in offsets of the file. A new version of the file
// brings new sections, and the old ones go with what was found in them.
export function cachedSections<T extends { start: number; end: number }>(
  read: (section: Section) => T[],
) {
  const cache = new WeakMap<Section, T[]>();
  return (sections: readonly Section[]) =>
    sections.flatMap((section) => {
      let found = cache.get(section);
      if (!found) {
        found = read(section).map((item) => ({
          ...item,
          start: section.start + item.start,
          end: section.start + item.end,
        }));
        cache.set(section, found);
      }
      return found;
    });
}

// Original nodes carry file offsets, while section.text has relative offsets.
const mappings = new WeakMap<Section, YAMLMap>();
export function sectionMapping(section: Section) {
  return mappings.get(section);
}

// What the checks read of a section, parsed once for as long as its text stays
// the same. The ranges count from the start of its own text. The tree is
// shared, so only read it: who wants to change a node parses the text again.
const sectionTrees = new WeakMap<ValidationSection, YamlDocument>();
export function sectionYaml(section: ValidationSection) {
  let tree = sectionTrees.get(section);
  if (!tree) {
    tree = parseYaml(section.text, { customTags: placeholders });
    sectionTrees.set(section, tree);
  }
  return tree;
}

// An edit changes one section and moves the others. Those keep their tree. The
// tree of a section that is gone goes with it.
function keepTrees(before: Section[], after: Section[]) {
  const trees = new Map<string, YamlDocument>();
  for (const section of before) {
    const tree = sectionTrees.get(section);
    if (tree) trees.set(section.text, tree);
  }

  for (const section of after) {
    const tree = trees.get(section.text);
    if (tree) sectionTrees.set(section, tree);
  }
}

export function parsedSections(
  text: string,
  domain: string | undefined,
  doc: YamlDocument,
): Section[] {
  if (
    domain &&
    !["automation", "script", "homeassistant", "packages"].includes(domain)
  )
    return [];
  if (isUnreadable(doc, text)) return [];
  const result: Section[] = [];
  function collect(kind: Kind, value: unknown) {
    for (const map of kind === "automation" ? rows(value) : scripts(value)) {
      if (!map.range || map.flow || map.tag || map.anchor) continue;
      const [first, last] = map.range;
      const start = lineStart(text, first);
      if (!/^ *(?:- +)?$/.test(text.slice(start, first))) continue;

      // YAML leaves trailing spaces and empty lines outside the node range.
      // Keep them for completion, stopping before a sibling's indentation.
      const blank = /[ \t\r\n]*/y;
      blank.lastIndex = last;
      blank.exec(text);
      let end = blank.lastIndex;
      if (end < text.length) end = text.lastIndexOf("\n", end - 1);
      if (end <= first) continue;
      if (text[end - 1] === "\r") end--;
      const section = {
        kind,
        start,
        end,
        text: " ".repeat(first - start) + text.slice(first, end),
      };
      mappings.set(section, map);
      result.push(section);
    }
  }
  function packageSections(root: unknown) {
    if (!isMap(root)) return;
    for (const pair of root.items) {
      if (!isScalar(pair.key)) continue;
      const kind = sectionDomain(String(pair.key.value));
      if (kind === "automation" || kind === "script") collect(kind, pair.value);
    }
  }
  if (domain === "automation" || domain === "script")
    collect(domain, doc.contents);
  else
    for (const map of integrationMaps(doc.contents, domain))
      packageSections(map);
  return result;
}

// Formatting can check every section of a document. Collect protected ranges
// once per version. Skipping their children keeps them disjoint and ordered.
const protectedRanges = cachedAnalysis((source) => {
  const ranges: [number, number][] = [];
  visit(configurationYaml(source), {
    Value(_, node) {
      if (!node.range) return visit.SKIP;
      if (node.anchor || node.tag) {
        ranges.push([node.range[0], node.range[1]]);
        return visit.SKIP;
      }
    },
  });
  return ranges;
});

// Whether an edit here could change something elsewhere: what is inside an
// anchor counts for every alias of it.
export function inProtectedYaml(
  source: ConfigurationDocument,
  start: number,
  end: number,
) {
  const ranges = protectedRanges(source);
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (ranges[mid][1] <= start) low = mid + 1;
    else high = mid;
  }
  return low < ranges.length && ranges[low][0] < end;
}

export function checkSectionEdit(
  source: ConfigurationDocument,
  section: Pick<Section, "start" | "text">,
) {
  if (configurationYaml(source).errors.length)
    throw new Error(t("Resolve YAML errors before editing this section."));
  // A collection above the section could be reused elsewhere by an alias.
  const end = section.start + section.text.length;
  if (inProtectedYaml(source, section.start, end))
    throw new Error(t("Edit anchored or tagged YAML manually."));
}

// The same question, for a menu that leaves out what cannot be done. A draft
// holds nothing but its own section, so there it can always.
export function sectionEditable(
  doc: Pick<TextDocument, "uri" | "version" | "getText">,
  section: Pick<Section, "start" | "text">,
) {
  if (doc.uri.scheme === "spook") return true;
  try {
    checkSectionEdit(doc, section);
    return true;
  } catch {
    // An anchor or a tag around the section can affect more than this part.
    return false;
  }
}
