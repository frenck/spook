import { isMap, type YAMLMap } from "yaml";

import { mapping } from "../../protocol/values.ts";
import { parsedSections, sectionMapping } from "../configuration/sections.ts";
import { referenceTags } from "../configuration/tags.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import {
  type Change,
  changesBetween,
  type Config,
} from "../drafts/history/changes.ts";
import { parseYaml } from "../yaml/parse.ts";

// What the text is: a draft of one kind, or a file and the part of the
// configuration that ends up in it.
export type Shape =
  { kind: DocumentKind } | { context?: string; dashboard: boolean };

// An automation, script, scene or dashboard in it. Its positions are about the
// whole document.
export type Item = {
  kind: DocumentKind;
  root: YAMLMap;
  text: string;
  document: string;
};

export type Version = { content: unknown; items: Item[]; shape: Shape };

// The name of a secret or an input is not its value, but another name is
// another value.
const named = referenceTags.map(({ tag }) => ({
  tag,
  resolve: (value: string) => `${tag} ${value}`,
}));

// Undefined when the YAML has a mistake. Then there is nothing to compare.
export function readVersion(text: string, shape: Shape): Version | undefined {
  const draft = "kind" in shape;
  try {
    const doc = parseYaml(text, { customTags: draft ? undefined : named });
    if (doc.errors.length || (draft && doc.warnings.length)) return;

    const root = doc.contents;
    if (draft && !isMap(root)) return;
    const content: unknown = doc.toJS();
    return { content, items: itemsIn(text, shape, doc), shape };
  } catch {
    // Too many aliases, or nested too deep.
  }
}

function itemsIn(
  text: string,
  shape: Shape,
  doc: Parameters<typeof parsedSections>[2],
): Item[] {
  const root = doc.contents;
  const whole = (kind: DocumentKind) =>
    isMap(root) ? [{ kind, root, text, document: text }] : [];
  if ("kind" in shape) return whole(shape.kind);
  if (shape.dashboard) return whole("dashboard");

  const blueprint = isMap(root) && root.get("blueprint", true);
  const domain = isMap(blueprint) && blueprint.get("domain");
  if (domain === "automation" || domain === "script") return whole(domain);

  return parsedSections(text, shape.context, doc).flatMap((section) => {
    const row = sectionMapping(section);
    return row
      ? [{ kind: section.kind, root: row, text: section.text, document: text }]
      : [];
  });
}

// The items by the ID or the name that they have.
function byName(items: Config[], key: string) {
  const named = new Map<string | number, Config[]>();
  for (const item of items) {
    const name = item[key];
    if (typeof name !== "string" && typeof name !== "number") continue;
    const same = named.get(name);
    if (same) same.push(item);
    else named.set(name, [item]);
  }
  return named;
}

type Pairs = { pairs: [Config, Config][]; before: Config[]; after: Config[] };

// The same automation has the same ID, or else the same name. What is left has
// neither, or shares it with another one.
function samePairs(before: Config[], after: Config[]): Pairs {
  const pairs: [Config, Config][] = [];
  for (const key of ["id", "alias"]) {
    const others = byName(after, key);
    const paired = new Set<Config>();
    for (const [name, [item, ...twins]] of byName(before, key)) {
      const [other, ...more] = others.get(name) ?? [];
      if (!other || more.length || twins.length) continue;
      pairs.push([item, other]);
      paired.add(item).add(other);
    }
    before = before.filter((item) => !paired.has(item));
    after = after.filter((item) => !paired.has(item));
  }
  return { pairs, before, after };
}

type Compared = { changes: Change[]; only?: [Config, Config] };

function add(key: string, counts: Omit<Change, "key">): Change[] {
  const told = Object.entries(counts).filter(([, count]) => count);
  return told.length ? [{ key, ...Object.fromEntries(told) }] : [];
}

// Another ID is another automation. Without one, or with one that is there
// twice, only their place in the file tells which one is which.
function compareRest(before: Config[], after: Config[]): Change | undefined {
  const ids = new Set(after.map(({ id }) => id));
  const different =
    [...before, ...after].every(({ id }) => id !== undefined) &&
    !before.some(({ id }) => ids.has(id));
  return different
    ? add("automation", { added: after.length, removed: before.length })[0]
    : changesBetween({ automation: before }, { automation: after })[0];
}

function compareAutomations(before: Config[], after: Config[]): Compared {
  const { pairs, ...rest } = samePairs(before, after);
  const changed = pairs.filter((pair) => changesBetween(...pair).length);
  const order = (list: Config[], side: 0 | 1) => {
    const places = new Map(pairs.map((pair, index) => [pair[side], index]));
    return list.flatMap((item) => places.get(item) ?? []);
  };
  const [moves] = changesBetween(
    { automation: order(before, 0) },
    { automation: order(after, 1) },
  );
  const others = compareRest(rest.before, rest.after);
  if (others && !(others.count || others.added || others.removed))
    return { changes: [others] };

  const count = changed.length + (others?.count ?? 0);
  return {
    changes: add("automation", {
      count,
      added: others?.added,
      removed: others?.removed,
      moved: (moves?.moved ?? 0) + (others?.moved ?? 0),
    }),
    only: changed.length === 1 && !moves && !others ? changed[0] : undefined,
  };
}

function compareScripts(before: Config, after: Config): Compared {
  const both = Object.keys(before).filter((key) => Object.hasOwn(after, key));
  const changed = both.filter(
    (key) =>
      changesBetween({ [key]: before[key] }, { [key]: after[key] }).length,
  );
  const added = Object.keys(after).length - both.length;
  const removed = Object.keys(before).length - both.length;
  const [left, right] = [before[changed[0]], after[changed[0]]];
  const single = changed.length === 1 && !added && !removed;
  return {
    changes: add("script", { count: changed.length, added, removed }),
    only: single && mapping(left) && mapping(right) ? [left, right] : undefined,
  };
}

const configs = (value: unknown): Config[] | undefined => {
  const list = mapping(value) ? [value] : (value ?? []);
  return Array.isArray(list) && list.every(mapping) ? list : undefined;
};

// A whole file is counted in automations and scripts. When only one of them
// changed, what changed inside it says more.
function changesInFile(before: Config, after: Config): Change[] {
  const rest = [{ ...before }, { ...after }];
  const found: Compared[] = [];
  function compare(key: string, how: () => Compared | undefined) {
    if (!Object.hasOwn(before, key) && !Object.hasOwn(after, key)) return;
    const compared = how();
    if (!compared) return;
    found.push(compared);
    for (const side of rest) delete side[key];
  }

  compare("automation", () => {
    const [left, right] = [
      configs(before.automation),
      configs(after.automation),
    ];
    return left && right && compareAutomations(left, right);
  });
  compare("script", () => {
    const [left, right] = [before.script ?? {}, after.script ?? {}];
    return mapping(left) && mapping(right)
      ? compareScripts(left, right)
      : undefined;
  });

  const others = changesBetween(rest[0], rest[1]);
  const different = found.filter(({ changes }) => changes.length);
  const [{ only } = { only: undefined }] = different;
  if (only && different.length === 1 && !others.length)
    return changesBetween(...only);
  return [...different.flatMap(({ changes }) => changes), ...others];
}

// Home Assistant takes more than one list of automations, with a label after
// the key.
function withoutLabels(config: Config): Config {
  const result = { ...config };
  const labelled = Object.keys(config).filter((key) =>
    /^automation \S/.test(key),
  );
  const lists = [config.automation, ...labelled.map((key) => config[key])].map(
    configs,
  );
  if (!labelled.length || !lists.every((list) => list)) return result;

  for (const key of labelled) delete result[key];
  return { ...result, automation: lists.flat() };
}

// A file holds a list, scripts by their key, or a part of the configuration.
function asConfig({ content, shape }: Version): Config {
  const context = "context" in shape ? shape.context : undefined;
  if (Array.isArray(content))
    return { [context === "automation" ? context : "items"]: content };
  if (!mapping(content)) return { value: content };

  const single = ["sequence", "use_blueprint", "blueprint"].some((key) =>
    Object.hasOwn(content, key),
  );
  return context === "script" && !single
    ? { script: content }
    : withoutLabels(content);
}

export function changesOf(before: Version, after: Version): Change[] {
  return "kind" in after.shape
    ? changesBetween(before.content as Config, after.content as Config)
    : changesInFile(asConfig(before), asConfig(after));
}
