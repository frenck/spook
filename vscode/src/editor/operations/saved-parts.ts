import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  parseDocument,
} from "yaml";

import { platformDomains } from "../configuration/authoring/integration-scopes.ts";
import { blueprintDomain } from "../configuration/paths.ts";
import type { Project } from "../configuration/project.ts";
import { referenceTags } from "../configuration/tags.ts";
import { containers, reloadDomains } from "./reload-context.ts";
import { reloadFor } from "./reloads.ts";

// What makes Home Assistant read a part of a file. Unknown is an answer too:
// then it is one of the two, and somebody has to choose.
export type Way = `${string}.${string}` | "restart" | "unknown";

// One part of a saved file, and what it says. The text is only there to be
// compared with another version, so comments and spacing are not in it.
export type Part = { way: Way; says: string };
export type Parts = Map<string, Part>;

const longest = 1_000_000;
const nested = new Set(["homeassistant", "frontend"]);
const startupOnly = new Set(["auth_providers", "auth_mfa_modules"]);

function parse(text: string) {
  return parseDocument(text, {
    stringKeys: true,
    // Home Assistant only warns about a key that is there twice.
    uniqueKeys: false,
    customTags: referenceTags,
    logLevel: "error",
    prettyErrors: false,
  });
}

// One saved version of a file. A long one takes a while to parse, so what looks
// at it shares this.
export type Saved = {
  text: string;
  root: unknown;
  // Where the YAML stops making sense, for Home Assistant as well.
  error?: number;
};

export function readSaved(text: string): Saved {
  const { contents, errors } = parse(text);
  return { text, root: contents, error: errors[0]?.pos[0] };
}

function says(node: unknown): string {
  return JSON.stringify(content(node)) ?? "";
}

function content(node: unknown): unknown {
  if (isAlias(node)) return ["*", node.source];
  if (isMap(node))
    return [
      node.tag,
      node.anchor,
      node.items.map(({ key, value }) => [content(key), content(value)]),
    ];
  if (isSeq(node)) return [node.tag, node.anchor, node.items.map(content)];
  if (isScalar(node))
    return [node.tag, node.anchor, node.type === "PLAIN", String(node.value)];
  return null;
}

function text(node: unknown) {
  return isScalar(node) && typeof node.value === "string" && !node.tag
    ? node.value
    : undefined;
}

// A sensor or a light in YAML belongs to the integration that it names as its
// platform. That integration may have a reload, the sensors as a whole do not.
function platformParts(node: unknown, at: string, parts: Parts) {
  const items = isSeq(node) && !node.tag ? node.items : [node];
  const platforms = new Map<string | undefined, string[]>();
  for (const item of items) {
    const platform = isMap(item) ? text(item.get("platform", true)) : undefined;
    platforms.set(platform, [...(platforms.get(platform) ?? []), says(item)]);
  }
  for (const [platform, found] of platforms)
    parts.set(`${at}/${platform ?? ""}`, {
      way: platform ? `${platform}.reload` : "unknown",
      says: found.join("\n"),
    });
}

// Other parts of the file can repeat what has an anchor.
function anchored(node: Node) {
  return "anchor" in node && !!node.anchor;
}

// Follows the containers of a configuration down to the parts that Home
// Assistant reads as one, the same way as the reload for a cursor does.
function collect(node: unknown, area: string, at: string, parts: Parts) {
  if (!isMap(node) || node.tag || node.anchor || node.has("<<")) {
    if (node !== null)
      parts.set(at, { way: wayOfContainer(area), says: says(node) });
    return;
  }
  for (const { key, value } of node.items) {
    const label = text(key);
    if (label === undefined) continue;
    const name = label.split(" ")[0];
    const where = `${at}/${label}`;

    if (area === "packages") collect(value, "package", where, parts);
    else if (area === "homeassistant" && name === "packages")
      collect(value, "packages", where, parts);
    else if (area === "homeassistant")
      parts.set(where, {
        way: startupOnly.has(name) ? "restart" : reloadFor("homeassistant"),
        says: says(value),
      });
    else if (area === "frontend")
      parts.set(where, {
        way: name === "themes" ? reloadFor("themes") : "restart",
        says: says(value),
      });
    else if (nested.has(name) && isMap(value))
      collect(value, name, where, parts);
    // Nothing below it yet, so there is nothing to read either.
    else if (nested.has(name) && isScalar(value) && value.value === null)
      continue;
    else if (isAlias(value) || (isNode(value) && anchored(value)))
      parts.set(where, { way: "unknown", says: says(value) });
    else if (platformDomains.has(name)) platformParts(value, where, parts);
    else parts.set(where, { way: wayOf(name), says: says(value) });
  }
}

// An include or an anchor hides which parts are in it.
function wayOfContainer(area: string): Way {
  return area === "homeassistant" ? reloadFor(area) : "unknown";
}

function wayOf(domain: string): Way {
  // Dashboards need a restart, but their resources have a reload of their own.
  if (domain === "lovelace") return "unknown";
  if (domain === "frontend") return "restart";
  return /^[a-z][a-z0-9_]*$/.test(domain) ? reloadFor(domain) : "unknown";
}

function usesBlueprint(data: Project, domain: string, path: string) {
  const name = path.slice(`blueprints/${domain}/`.length);
  for (const file of data.links.keys())
    if (
      data
        .instanceIndex(file)
        ?.items.some((item) => item.domain === domain && item.path === name)
    )
      return true;
  return false;
}

// A secret that nothing uses yet changes nothing. For one that is used, only
// the files that use it know what reads it.
function secretParts(data: Project, root: unknown, parts: Parts) {
  if (!isMap(root)) return;
  const used = new Set<string>();
  for (const file of data.links.keys())
    for (const { name } of data.secretRefs(file)) used.add(name);
  for (const { key, value } of root.items) {
    const name = text(key);
    if (name !== undefined && used.has(name))
      parts.set(name, { way: "unknown", says: says(value) });
  }
}

// Whether an error in this file keeps Home Assistant from reading it. A
// dashboard only has a problem of its own.
export function readsFile(data: Project, path: string) {
  const blueprint = blueprintDomain(path);
  if (blueprint) return usesBlueprint(data, blueprint, path);
  const area = data.area(path);
  return area === "sentences" || (area !== "dashboard" && data.links.has(path));
}

// The parts of a file that Home Assistant only reads again when it is told to.
// None for a dashboard, which it reads by itself, and for a file that nobody
// includes. The YAML has to be valid.
export async function savedParts(
  data: Project,
  path: string,
  { text: source, root }: Saved,
): Promise<Parts> {
  const parts: Parts = new Map();
  if (source.length > longest) return parts;
  const whole = (way: Way) => parts.set("", { way, says: says(root) });

  if (/(?:^|\/)secrets\.yaml$/.test(path)) {
    secretParts(data, root, parts);
    return parts;
  }
  const blueprint = blueprintDomain(path);
  if (blueprint) {
    if (usesBlueprint(data, blueprint, path)) whole(reloadFor(blueprint));
    return parts;
  }
  if (!readsFile(data, path)) return parts;
  const area = data.area(path);
  if (area === "sentences") {
    whole(reloadFor("conversation"));
    return parts;
  }
  if (area && containers.has(area) && !data.limited) {
    collect(root, area, "", parts);
    return parts;
  }

  const [domain] = await reloadDomains(data, path, 0, source);
  if (domain && platformDomains.has(domain))
    platformParts(root, "/" + domain, parts);
  else whole(domain ? wayOf(domain) : "unknown");
  return parts;
}

// What is different between two versions of a file, by what reads it again.
export function changedParts(before: Parts | undefined, after: Parts) {
  const ways = new Set<Way>();
  if (!before) {
    for (const { way } of after.values()) ways.add(way);
    // One of these changed, and nobody knows which.
    return ways.size > 1 ? new Set<Way>(["unknown"]) : ways;
  }
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key);
    const now = after.get(key);
    if (old?.says === now?.says && old?.way === now?.way) continue;
    if (old) ways.add(old.way);
    if (now) ways.add(now.way);
  }
  return ways;
}

// Macros have no YAML around them, and one reload for all of them.
export const macroWay: Way = "homeassistant.reload_custom_templates";

export function isMacroFile(path: string) {
  return /^custom_templates\/.+\.jinja$/.test(path);
}
