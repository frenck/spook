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
    valid: () => boolean;
  };
};

// Resolve from the linked folders, even when the editor has no active document.
// Do not put YAML excerpts in the picker. A nearby field could contain a secret.
export async function showConfigurationReferences(
  projects: ReturnType<typeof configurationProjects>,
  linked: (folder: WorkspaceFolder) => boolean,
  id: string,
  current: () => boolean,
): Promise<void> {
  if (!workspace.isTrusted || !current()) return;
  const folders = (workspace.workspaceFolders ?? []).filter(linked);
  if (!folders.length) {
    void window.showInformationMessage(
      "Link a configuration folder to this home to find local references.",
    );
    return;
  }

  const loaded = await Promise.all(
    folders.map((folder) => projects.forFolder(folder)),
  );
  if (!current() || !workspace.isTrusted) return;
  const items: Choice[] = [];
  let partial = false;
  for (const [index, project] of loaded.entries()) {
    const folder = folders[index];
    if (!project || !project.current() || !linked(folder)) {
      partial = true;
      continue;
    }
    const valid = () =>
      current() &&
      project.current() &&
      linked(folder) &&
      !!workspace.workspaceFolders?.some(
        (item) => item.uri.toString() === folder.uri.toString(),
      );
    if (project.data.limited) partial = true;
    const matches = project.data
      .entityReferences(id)
      .sort(
        (a, b) =>
          a.path.localeCompare(b.path) ||
          a.start.line - b.start.line ||
          a.start.col - b.start.col,
      );
    let file: string | undefined;
    for (const { path, start, end } of matches) {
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
  if (!match?.valid()) return;
  const doc = await workspace.openTextDocument(
    projectUri(match.folder, match.path),
  );
  if (!match.valid() || doc.isClosed || doc.getText(match.range) !== id) return;
  await window.showTextDocument(doc, { selection: match.range });
}
