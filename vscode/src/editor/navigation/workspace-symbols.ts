import {
  languages,
  Location,
  Position,
  SymbolInformation,
  SymbolKind,
  workspace,
} from "vscode";

import {
  type configurationProjects,
  projectUri,
} from "../configuration/workspace.ts";

export function registerConfigurationSymbols(
  projects: ReturnType<typeof configurationProjects>,
) {
  return languages.registerWorkspaceSymbolProvider({
    async provideWorkspaceSymbols(query, token) {
      if (!workspace.isTrusted || token.isCancellationRequested) return [];
      const folders = workspace.workspaceFolders ?? [];
      const results = await Promise.all(
        folders.map(async (folder) => {
          const project = await projects.forFolder(folder);
          if (!project || token.isCancellationRequested) return;
          return { folder, project };
        }),
      );
      if (token.isCancellationRequested) return [];
      const terms = query.trim().toLowerCase().split(/\s+/);
      const matches: SymbolInformation[] = [];
      for (const result of results) {
        if (!result?.project.current()) continue;
        const { folder, project } = result;
        for (const { name, id, kind, path, line, column } of project.data
          .symbols) {
          const title = id && id !== name ? name + " · " + id : name;
          const search = title.toLowerCase();
          if (!terms.every((term) => search.includes(term))) continue;
          matches.push(
            new SymbolInformation(
              title,
              kind === "script" ? SymbolKind.Function : SymbolKind.Event,
              folders.length > 1 ? folder.name + " / " + path : path,
              new Location(
                projectUri(folder, path),
                new Position(line, column),
              ),
            ),
          );
        }
      }
      return matches;
    },
  });
}
