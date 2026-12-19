import { isMap, isScalar, parseDocument, type Node, type YAMLMap } from "yaml";

import {
  configuration,
  projectPaths,
  resolvePath,
  type ProjectFiles,
} from "../paths.ts";

// Why a lookup gave no file. Never carries text from the configuration: a
// YAML error message or a value preview can contain anything.
export type DashboardSourceProblem =
  | "invalid-url-path"
  | "unreadable"
  | "too-large"
  | "invalid-yaml"
  | "not-declared"
  | "unsupported"
  | "not-yaml-mode"
  | "unsafe-filename"
  | "missing-file";

export type DashboardSource =
  | { path: string; problem?: undefined }
  | { path?: undefined; problem: DashboardSourceProblem };

// Home Assistant takes a YAML dashboard key when slugify(key, "-") keeps it
// unchanged and it holds a hyphen, or when it is exactly "lovelace". This is
// the ASCII part of that rule, which is all Spook needs to match a key.
const urlPathPattern = /^(?:lovelace|[a-z0-9]+(?:-[a-z0-9]+)+)$/;

function problem(reason: DashboardSourceProblem): DashboardSource {
  return { problem: reason };
}

// A plain string key, as written. Tags, merge keys and block scalars make the
// meaning of a key depend on more than its text, so they never match.
function plainKey(key: unknown) {
  if (
    !isScalar(key) ||
    key.tag ||
    key.anchor ||
    typeof key.value !== "string" ||
    key.value === "<<" ||
    key.type === "BLOCK_LITERAL" ||
    key.type === "BLOCK_FOLDED"
  )
    return;
  return key.value;
}

// The one value under `name`, or why there is none. Every key of the mapping
// is checked, so a merge key or tagged key elsewhere can not add a second
// `name` that the YAML parser does not see as a duplicate.
function child(map: YAMLMap, name: string) {
  let found: unknown;
  for (const { key, value } of map.items) {
    const text = plainKey(key);
    if (text === undefined) return { unsupported: true };
    if (text === name) found = value;
  }
  return { value: found };
}

// A mapping Spook can read without following anything: no tag (like
// `!include`), no alias, no anchor shared with something else.
function plainMap(node: unknown): node is YAMLMap {
  return isMap(node) && !node.tag && !(node as Node).anchor;
}

function plainString(node: unknown) {
  if (
    !isScalar(node) ||
    node.tag ||
    node.anchor ||
    typeof node.value !== "string" ||
    node.type === "BLOCK_LITERAL" ||
    node.type === "BLOCK_FOLDED"
  )
    return;
  return node.value;
}

// The `lovelace: dashboards:` mapping written out in configuration.yaml, or
// why there is none. Parses the text once.
function declaredDashboards(text: string): YAMLMap | DashboardSourceProblem {
  const doc = parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    logLevel: "error",
    prettyErrors: false,
  });
  // Duplicate keys are errors here, which is what keeps the lookup exact.
  if (doc.errors.length) return "invalid-yaml";
  if (!doc.contents) return "not-declared";

  let node: unknown = doc.contents;
  for (const name of ["lovelace", "dashboards"]) {
    if (!plainMap(node)) return "unsupported";
    const { value, unsupported } = child(node, name);
    if (unsupported) return "unsupported";
    if (value === undefined) return "not-declared";
    node = value;
  }
  if (!plainMap(node)) return "unsupported";

  return node;
}

// The safe source file of one dashboard declaration.
function declaredSource(node: unknown): DashboardSource {
  if (!plainMap(node)) return problem("unsupported");

  const mode = child(node, "mode");
  const filename = child(node, "filename");
  if (mode.unsupported || filename.unsupported) return problem("unsupported");

  // Home Assistant requires `mode: yaml` written exactly like that here.
  if (plainString(mode.value) !== "yaml") return problem("not-yaml-mode");

  const declared = plainString(filename.value);
  if (declared === undefined) return problem("unsafe-filename");

  // The filename is relative to the configuration directory. Take it only
  // when it already is the normalized, safe form: no `./`, no `..`, nothing
  // absolute, hidden or private, and a YAML extension.
  const path = resolvePath(configuration, declared);
  if (path !== declared || !/\.ya?ml$/i.test(path))
    return problem("unsafe-filename");

  return { path };
}

// The declared filename of the YAML dashboard at `urlPath`, read from the
// text of configuration.yaml. Only `lovelace: dashboards:` written out in
// that file counts. An include, a secret, a package or a default like
// ui-lovelace.yaml is never followed or assumed.
export function dashboardSource(
  text: string,
  urlPath: string,
): DashboardSource {
  if (!urlPathPattern.test(urlPath)) return problem("invalid-url-path");

  const dashboards = declaredDashboards(text);
  if (typeof dashboards === "string") return problem(dashboards);

  const { value, unsupported } = child(dashboards, urlPath);
  if (unsupported) return problem("unsupported");
  if (value === undefined) return problem("not-declared");

  return declaredSource(value);
}

type Declaration = { file: string; path: string; title: string };

// Keep declarations separate from their files. Two paths can point at one
// file, and a change of URL path need not change the dashboard YAML.
export function dashboardDeclarations(text: string): Declaration[] {
  const dashboards = declaredDashboards(text);
  if (typeof dashboards === "string") return [];
  const result: Declaration[] = [];
  for (const { key, value } of dashboards.items) {
    const id = plainKey(key);
    // One odd key makes every lookup unsupported, so it does here too.
    if (id === undefined) return [];
    if (!urlPathPattern.test(id)) continue;
    const source = declaredSource(value);
    if (!source.path || !isMap(value)) continue;
    const title = plainString(value.get("title", true))?.trim();
    result.push({
      file: source.path,
      path: "/" + id,
      title: title && !/[{}\p{Cc}\p{Cf}]|\$\(/u.test(title) ? title : id,
    });
  }
  return result;
}

export function dashboardFiles(text: string): string[] {
  return [...new Set(dashboardDeclarations(text).map(({ file }) => file))];
}

// Read configuration.yaml from `files`, look up `urlPath`, and confirm the
// declared file exists as a regular file in the project.
export async function findDashboardSource(
  files: ProjectFiles,
  urlPath: string,
): Promise<DashboardSource> {
  if (!urlPathPattern.test(urlPath)) return problem("invalid-url-path");

  const paths = projectPaths(files);
  if (
    (await paths.entry(configuration).catch(() => undefined))?.directory !==
    false
  )
    return problem("unreadable");

  let text: string;
  try {
    text = await files.read(configuration);
  } catch {
    return problem("unreadable");
  }
  if (typeof text !== "string") return problem("unreadable");
  if (text.length > 1_000_000) return problem("too-large");

  const source = dashboardSource(text, urlPath);
  if (!source.path) return source;

  const target = await paths.entry(source.path).catch(() => undefined);
  if (target?.directory !== false) return problem("missing-file");

  return source;
}
