import { isMap, type Node, visit, type YAMLMap } from "yaml";

import { instance } from "../configuration/blueprints/inputs.ts";
import { definitionPath } from "../configuration/blueprints/usage.ts";
import { flowContext } from "../configuration/package-scope.ts";
import type { Domain } from "../configuration/paths.ts";
import type { Project } from "../configuration/project.ts";
import { parsedSections, sectionMapping } from "../configuration/sections.ts";
import type { SearchFile } from "../search/home-search.ts";
import { type MacroUse, macroUses } from "../templates/macros/uses.ts";
import { parseYaml } from "../yaml/parse.ts";
import type { Call } from "./fit.ts";
import {
  isUseOf,
  type ScriptName,
  type ScriptUse,
  scriptUses,
} from "./script-uses.ts";
import type { UserKind } from "./words.ts";

export type Target =
  | { kind: "script"; script: ScriptName }
  | { kind: "blueprint"; domain: Domain; path: string }
  | { kind: "macro"; path: string; name: string };

// Something that uses it, in one text. The key is what Home Assistant knows
// it by, so the same automation in a file and in the home is one user.
export type UserInText = {
  kind: UserKind;
  key: string;
  name: string;
  start: number;
  // Not there when Spook cannot tell what it gives.
  calls?: Call[];
};

type Owner = Pick<UserInText, "kind" | "key" | "name">;
type By<Use> = Use & { by: Owner };

// Every script and every macro one text uses, and who does. Looking for one of
// them is quick after this, also when a file has a hundred.
export type Uses = {
  scripts: By<ScriptUse>[];
  macros: By<Omit<MacroUse, "owner">>[];
};

function parsed(text: string) {
  const doc = parseYaml(text);
  if (!doc.errors.length) return doc.contents;
}

// The templates in YAML, each a text of its own with its own imports.
function macrosIn(root: Node) {
  const found: MacroUse[] = [];
  visit(root, {
    Scalar(_, { value, range }) {
      if (typeof value !== "string" || !value.includes(".jinja")) return;
      const start = range?.[0] ?? 0;
      for (const use of macroUses(value)) found.push({ ...use, start });
    },
  });
  return found;
}

export type Lookup = Exclude<Target, { kind: "blueprint" }>;

function placesOf({ scripts, macros }: Uses, target: Lookup) {
  return target.kind === "script"
    ? scripts.filter((use) => isUseOf(use, target.script))
    : macros.filter(
        ({ path, macro }) => path === target.path && macro === target.name,
      );
}

// Who uses this script or macro. One user can do that in more than one place.
export function usersOf(uses: Uses, target: Lookup): UserInText[] {
  const users = new Map<string, UserInText>();
  for (const { by, start, call } of placesOf(uses, target)) {
    const id = by.kind + ":" + by.key;
    const user = users.get(id) ?? { ...by, start };
    users.set(id, user);
    if (call) (user.calls ??= []).push(call);
    // A dashboard that only shows a script gives it nothing. A macro that is
    // handed on can get anything.
    else if (target.kind === "script") user.calls ??= [];
  }
  return [...users.values()];
}

function filledIn(names: Iterable<string>, open = false): Call {
  return { names: [...names], positions: 0, ...(open && { open }) };
}

function titleIn(root: YAMLMap, dashboard: boolean) {
  const title = root.get(dashboard ? "title" : "alias");
  if (typeof title === "string" && title.trim()) return title;
}

type DocumentText = Pick<SearchFile, "ref" | "key" | "text">;

function ownerOf({ ref, key }: DocumentText, root: YAMLMap): Owner | undefined {
  if (ref.kind === "scene") return;
  const name = titleIn(root, ref.kind === "dashboard") ?? ref.id;
  return { kind: ref.kind, key, name };
}

// One automation, script or dashboard that Home Assistant keeps itself. Gives
// nothing when the text cannot be read.
export function usesInDocument(file: DocumentText): Uses | undefined {
  const root = parsed(file.text);
  if (!isMap(root)) return;
  const by = ownerOf(file, root);
  if (!by) return;
  return {
    scripts: scriptUses(root, by.kind === "dashboard").map((use) => ({
      ...use,
      by,
    })),
    macros: macrosIn(root).map((use) => ({ ...use, by })),
  };
}

export type Instance = { domain: string; path: string; user: UserInText };

// The blueprint that automation or script is made from.
export function instanceInDocument(file: DocumentText): Instance | undefined {
  const root = parsed(file.text);
  const by = isMap(root) && ownerOf(file, root);
  const item = by && instance(file.text);
  if (!item) return;
  const calls = [filledIn(item.inputs.keys())];
  return {
    domain: by.kind,
    path: item.path,
    user: { ...by, start: item.start, calls },
  };
}

type Place = { data: Project; path: string };

// Who owns this place in a file, the way the rest of the editor names it.
function ownerAt({ data, path }: Place, offset: number) {
  const owner = data.symbols.find(
    (symbol) =>
      symbol.path === path && symbol.start <= offset && offset < symbol.end,
  );
  if (!owner) return;
  const { kind, id, name, start } = owner;
  return {
    kind,
    key: id
      ? kind === "script"
        ? id.slice("script.".length)
        : id
      : path + ":" + start,
    name,
  };
}

function dashboardOwner({ data, path }: Place) {
  const id = data.dashboardId(path);
  return { kind: "dashboard" as const, key: id ?? path, name: id ?? path };
}

function wholeFile(path: string): Owner {
  return { kind: "file", key: path, name: path };
}

// The same for a YAML file, where every automation and script counts apart.
export function usesInFile(place: Place, text: string): Uses | undefined {
  const doc = parseYaml(text);
  if (doc.errors.length) return;
  const root = doc.contents;
  if (!root) return { scripts: [], macros: [] };

  const dashboard =
    place.data.area(place.path) === "dashboard" && dashboardOwner(place);
  const macros = macrosIn(root).map((use) => ({
    ...use,
    by: dashboard || ownerAt(place, use.start) || wholeFile(place.path),
  }));
  if (dashboard) {
    const uses = isMap(root) ? scriptUses(root, true) : [];
    return { scripts: uses.map((use) => ({ ...use, by: dashboard })), macros };
  }

  const parts = parsedSections(text, flowContext(place), doc);
  const scripts = parts.flatMap((section) => {
    const mapping = sectionMapping(section);
    if (!mapping) return [];
    const by = ownerAt(place, mapping.range?.[0] ?? section.start) ?? {
      kind: section.kind,
      key: place.path + ":" + section.start,
      name: place.path,
    };
    return scriptUses(mapping, false).map((use) => ({ ...use, by }));
  });
  return { scripts, macros };
}

export const macroKey = (path: string, name: string) => path + "#" + name;

// Macros can use each other, in their own file or through an import.
export function usesInMacros(path: string, text: string): Uses {
  const macros = macroUses(text, path).map(({ owner, ...use }) => ({
    ...use,
    by: owner
      ? { kind: "macro" as const, key: macroKey(path, owner), name: owner }
      : wholeFile("custom_templates/" + path),
  }));
  return { scripts: [], macros };
}

// The project already knows every blueprint its files use, and the inputs
// they fill in. Nothing has to be read for this one.
export function blueprintUsers(
  data: Project,
  target: Extract<Target, { kind: "blueprint" }>,
) {
  const definition = "blueprints/" + target.domain + "/" + target.path;
  const users: (UserInText & { path: string })[] = [];
  for (const path of data.links.keys())
    for (const item of data.instanceIndex(path)?.items ?? []) {
      const place = { data, path };
      if (definitionPath(place, item) !== definition) continue;

      const link = data.links
        .get(path)
        ?.find(({ start }) => start === item.inputInclude);
      const elsewhere = link && data.blueprintInputs.uses.get(link)?.keys;
      const owner: Owner = ownerAt(place, item.start) ?? {
        kind: target.domain,
        key: path + ":" + item.start,
        name: path + ":" + (data.linePos(path, item.start)?.line ?? 1),
      };
      users.push({
        ...owner,
        path,
        start: item.start,
        calls: [
          filledIn(
            elsewhere?.keys() ?? item.inputs.keys(),
            item.inputInclude !== undefined && !elsewhere,
          ),
        ],
      });
    }
  return users;
}
