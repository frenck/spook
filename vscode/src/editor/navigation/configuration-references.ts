import {
  languages,
  Location,
  Range,
  QuickPickItemKind,
  window,
  workspace,
  type WorkspaceFolder,
  type QuickPickItem,
} from "vscode";
import { scriptLookup } from "./script-lookup.ts";
import { flowContext } from "../configuration/package-scope.ts";
import type { Project } from "../configuration/project.ts";
import { sections } from "../configuration/sections.ts";
import { referenceRoles } from "../search/reference-roles.ts";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import {
  projectUri,
  type configurationProjects,
} from "../configuration/workspace.ts";

export function registerConfigurationReferences(local: ConfigurationFile) {
  return languages.registerReferenceProvider(local.selector, {
    async provideReferences(doc, position, _context, token) {
      const source = await local.source(doc);
      if (!source?.current() || token.isCancellationRequested) return;
      const matches = source.data.entityLocations(
        source.path,
        doc.offsetAt(position),
      );
      if (!matches.length) return;
      return matches.map(
        ({ path, start, end }) =>
          new Location(
            projectUri(source.folder, path),
            new Range(start.line - 1, start.col - 1, end.line - 1, end.col - 1),
          ),
      );
    },
  });
}

type Choice = QuickPickItem & {
  match?: {
    folder: WorkspaceFolder;
    path: string;
    range: Range;
    expected: string;
    valid: () => boolean;
  };
};

type Projects = ReturnType<typeof configurationProjects>;
type Linked = (folder: WorkspaceFolder) => boolean;
type Current = () => boolean;
type Live = Parameters<typeof scriptLookup>[0];

async function references(
  projects: Projects,
  folders: WorkspaceFolder[],
  linked: Linked,
  id: string,
  current: Current,
  live?: Live,
) {
  const lookup =
    live && id.startsWith("script.")
      ? scriptLookup(
          live,
          () => workspace.isTrusted && current() && folders.some(linked),
        )
      : undefined;
  const [loaded, identities] = await Promise.all([
    Promise.all(
      folders.map((folder) =>
        projects.forFolder(folder).catch(() => undefined),
      ),
    ),
    lookup?.read(),
  ]);
  if (!current() || !workspace.isTrusted) return;
  const groups = [];
  let partial = false;
  for (const [index, project] of loaded.entries()) {
    const folder = folders[index];
    if (!project) {
      partial = true;
      continue;
    }
    const valid = () =>
      workspace.isTrusted &&
      current() &&
      project.current() &&
      linked(folder) &&
      !!workspace.workspaceFolders?.some(
        (item) => item.uri.toString() === folder.uri.toString(),
      );
    if (!valid()) {
      partial = true;
      continue;
    }
    if (project.data.limited) partial = true;
    const matches = project.data
      .entityReferences(id, identities)
      .sort(
        (a, b) =>
          a.path.localeCompare(b.path) ||
          a.start.line - b.start.line ||
          a.start.col - b.start.col,
      );
    groups.push({ folder, valid, matches, data: project.data });
  }
  return { groups, partial, lookup };
}

type Hit = {
  folder: string;
  path: string;
  location: Location;
  role?: string;
  valid?: (text: string) => Promise<boolean>;
};

// Only the picker needs labels. Reuse its sorted hits to read a matching
// file once, without retaining its text in the project or the returned hits.
async function rolesForFile(
  data: Project,
  path: string,
  id: string,
  valid: Current,
) {
  const roles = new Map<string, string>();
  for (const ref of data.blueprintEntities?.(path) ?? []) {
    if (ref.id !== id) continue;
    const pos = data.linePos(path, ref.start);
    if (pos) roles.set(pos.line + ":" + pos.col, "Blueprint input");
  }
  const dashboard = data.area(path) === "dashboard";
  const domain = flowContext({ data, path });
  if (
    !valid() ||
    (!dashboard &&
      domain &&
      !["script", "automation", "packages", "homeassistant"].includes(domain))
  )
    return roles;
  const text = await data.readSource(path).catch(() => undefined);
  if (!text || !valid()) return;
  const sources = dashboard
    ? [{ kind: "dashboard" as const, text, start: 0 }]
    : sections(text, domain);
  for (const source of sources) {
    if (!source.text.includes(id)) continue;
    for (const [offset, role] of referenceRoles(source.text, source.kind, id)) {
      const pos = data.linePos(path, source.start + offset);
      if (pos) roles.set(pos.line + ":" + pos.col, role);
    }
  }
  return roles;
}

export async function linkedReferences(
  projects: Projects,
  linked: Linked,
  id: string,
  current: Current,
  includeRoles = false,
  live?: Live,
): Promise<{ hits: Hit[]; truncated: boolean; current: Current }> {
  const hits: Hit[] = [];
  if (!workspace.isTrusted || !current())
    return { hits, truncated: false, current };
  const folders = (workspace.workspaceFolders ?? []).filter(linked);
  if (!folders.length) return { hits, truncated: false, current };
  const result = await references(projects, folders, linked, id, current, live);
  if (!result) return { hits, truncated: true, current: () => false };
  const { lookup } = result;
  const checks = result.groups.map((group) => group.valid);
  const valid = () =>
    workspace.isTrusted && current() && checks.every((check) => check());
  let truncated = result.partial;
  collect: for (const { folder, matches, data } of result.groups) {
    let file: string | undefined;
    let roles: Map<string, string> | undefined;
    for (const { path, start, end, action } of matches) {
      if (hits.length >= 1000) {
        truncated = true;
        break collect;
      }
      if (includeRoles && !action && file !== path) {
        file = path;
        roles = await rolesForFile(data, path, id, valid);
        if (!valid())
          return { hits: [], truncated: true, current: () => false };
      }
      const role =
        includeRoles && action
          ? "Action"
          : roles?.get(start.line + ":" + start.col);
      const range = new Range(
        start.line - 1,
        start.col - 1,
        end.line - 1,
        end.col - 1,
      );
      hits.push({
        folder: folder.name,
        ...(role && { role }),
        ...(lookup &&
          includeRoles && {
            valid: async (text: string) =>
              text === (action ?? id) &&
              valid() &&
              (await lookup.valid()) &&
              valid(),
          }),
        path,
        location: new Location(projectUri(folder, path), range),
      });
    }
  }
  if (lookup && (!(await lookup.valid()) || !valid()))
    return { hits: [], truncated: true, current: () => false };
  return { hits, truncated, current: valid };
}

// Resolve from the linked folders, even when the editor has no active document.
// Do not put YAML excerpts in the picker. A nearby field could contain a secret.
export async function showConfigurationReferences(
  projects: Projects,
  linked: Linked,
  id: string,
  current: Current,
  live?: Live,
): Promise<void> {
  if (!workspace.isTrusted || !current()) return;
  const folders = (workspace.workspaceFolders ?? []).filter(linked);
  if (!folders.length) {
    void window.showInformationMessage(
      "Link a configuration folder to this home to find local references.",
    );
    return;
  }

  const result = await references(projects, folders, linked, id, current, live);
  if (
    !result ||
    (result.lookup && !(await result.lookup.valid())) ||
    !result.groups.every((group) => group.valid())
  )
    return;
  const items: Choice[] = [];
  let { partial } = result;
  for (const { folder, valid, matches } of result.groups) {
    let file: string | undefined;
    for (const { path, start, end, action } of matches) {
      if (items.length >= 1000) {
        partial = true;
        break;
      }
      if (file !== path) {
        file = path;
        items.push({
          kind: QuickPickItemKind.Separator,
          label: folder.name + " / " + path,
        });
      }
      items.push({
        label:
          "$(symbol-reference) Line " + start.line + " · Column " + start.col,
        description: path,
        match: {
          folder,
          path,
          valid,
          expected: action ?? id,
          range: new Range(
            start.line - 1,
            start.col - 1,
            end.line - 1,
            end.col - 1,
          ),
        },
      });
    }
  }
  if (!items.length) {
    void window.showInformationMessage(
      "No references to " +
        id +
        " found in linked files." +
        (partial ? " Only part of the configuration was checked." : ""),
    );
    return;
  }
  const picked = await window.showQuickPick(items, {
    title: "Linked configuration · " + id,
    placeHolder: partial
      ? "Partial results · Search by file or line"
      : "Search by file or line",
    matchOnDescription: true,
  });
  const match = picked?.match;
  if (
    !match?.valid() ||
    (result.lookup && !(await result.lookup.valid())) ||
    !match.valid()
  )
    return;
  const doc = await workspace.openTextDocument(
    projectUri(match.folder, match.path),
  );
  if (
    (result.lookup && !(await result.lookup.valid())) ||
    !match.valid() ||
    doc.isClosed ||
    doc.getText(match.range) !== match.expected
  )
    return;
  await window.showTextDocument(doc, { selection: match.range });
}
