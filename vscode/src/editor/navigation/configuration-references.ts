import {
  languages,
  Location,
  type QuickPickItem,
  QuickPickItemKind,
  Range,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import { compareText, t } from "../../i18n.ts";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import {
  type configurationProjects,
  projectUri,
} from "../configuration/workspace.ts";
import { scriptLookup } from "./script-lookup.ts";

export function registerConfigurationReferences(
  local: Pick<ConfigurationFile, "selector" | "source">,
) {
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

const referenceLimit = 1000;

type Projects = ReturnType<typeof configurationProjects>;
type Linked = (folder: WorkspaceFolder) => boolean;
type Current = () => boolean;
type Live = Parameters<typeof scriptLookup>[0];
type Data = NonNullable<Awaited<ReturnType<Projects["forFolder"]>>>["data"];
type Group = {
  folder: WorkspaceFolder;
  valid: Current;
  matches: ReturnType<Data["entityReferences"]>;
  data: Data;
};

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
  const groups: Group[] = [];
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
          compareText(a.path, b.path) ||
          a.start.line - b.start.line ||
          a.start.col - b.start.col,
      );
    groups.push({ folder, valid, matches, data: project.data });
  }

  // The home can rename a script while the files are read. It is asked first,
  // because the folders can change while it answers.
  async function stillValid(checked: Pick<Group, "valid">[] = groups) {
    if (lookup && !(await lookup.valid())) return false;
    return (
      workspace.isTrusted &&
      current() &&
      checked.every((group) => group.valid())
    );
  }

  return { groups, partial, verified: !!lookup, stillValid };
}

type Hit = {
  folder: string;
  path: string;
  location: Location;
  role?: string;
  valid?: (text: string) => Promise<boolean>;
};

export async function linkedReferences(
  projects: Projects,
  linked: Linked,
  id: string,
  current: Current,
  includeRoles = false,
  live?: Live,
): Promise<{
  hits: Hit[];
  truncated: boolean;
  limited?: boolean;
  current: Current;
}> {
  const hits: Hit[] = [];
  if (!workspace.isTrusted || !current())
    return { hits, truncated: false, current };
  const folders = (workspace.workspaceFolders ?? []).filter(linked);
  if (!folders.length) return { hits, truncated: false, current };
  const result = await references(projects, folders, linked, id, current, live);
  if (!result) return { hits, truncated: true, current: () => false };
  const { verified, stillValid } = result;
  const checks = result.groups.map((group) => group.valid);
  const valid = () =>
    workspace.isTrusted && current() && checks.every((check) => check());
  let limited = false;
  collect: for (const { folder, matches, data } of result.groups) {
    for (const { path, start, end, action } of matches) {
      if (hits.length >= referenceLimit) {
        limited = true;
        break collect;
      }
      const role = includeRoles
        ? action
          ? "Action"
          : data.referenceRole(path, start.line, start.col)
        : undefined;
      const range = new Range(
        start.line - 1,
        start.col - 1,
        end.line - 1,
        end.col - 1,
      );
      hits.push({
        folder: folder.name,
        ...(role && { role }),
        ...(verified &&
          includeRoles && {
            valid: async (text: string) =>
              text === (action ?? id) && valid() && (await stillValid()),
          }),
        path,
        location: new Location(projectUri(folder, path), range),
      });
    }
  }
  if (!(await stillValid()))
    return { hits: [], truncated: true, current: () => false };
  return {
    hits,
    truncated: result.partial || limited,
    limited,
    current: valid,
  };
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
      t("Link a configuration folder to this home to find local references."),
    );
    return;
  }

  const result = await references(projects, folders, linked, id, current, live);
  if (!result || !(await result.stillValid())) return;
  const items: Choice[] = [];
  const { partial } = result;
  let shown = 0;
  let limited = false;
  for (const { folder, valid, matches } of result.groups) {
    let file: string | undefined;
    for (const { path, start, end, action } of matches) {
      if (shown === referenceLimit) {
        limited = true;
        break;
      }
      shown++;
      if (file !== path) {
        file = path;
        items.push({
          kind: QuickPickItemKind.Separator,
          label: folder.name + " / " + path,
        });
      }
      items.push({
        label:
          "$(symbol-reference) " +
          t("Line {0} · Column {1}", start.line, start.col),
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
      t("No references to {0} found in linked files.", id) +
        (partial ? " " + t("Only part of the configuration was checked.") : ""),
    );
    return;
  }
  const picked = await window.showQuickPick(items, {
    title: [
      t("Linked configuration"),
      id,
      limited && t("First {0}. There are more.", shown),
    ]
      .filter(Boolean)
      .join(" · "),
    placeHolder: partial
      ? t("Partial results · Search by file or line")
      : t("Search by file or line"),
    matchOnDescription: true,
  });
  const match = picked?.match;
  // Only the folder of the choice matters now. Another one may have changed.
  if (!match?.valid() || !(await result.stillValid([match]))) return;
  const doc = await workspace.openTextDocument(
    projectUri(match.folder, match.path),
  );
  if (
    !(await result.stillValid([match])) ||
    doc.isClosed ||
    doc.getText(match.range) !== match.expected
  )
    return;
  await window.showTextDocument(doc, { selection: match.range });
}
