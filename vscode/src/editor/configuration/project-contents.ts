import type { Flow } from "../navigation/script-calls.ts";
import { scriptNavigation } from "../navigation/script-links.ts";
import { blueprintEntities } from "./blueprints/entity-references.ts";
import type { inputFiles } from "./blueprints/input-files.ts";
import { projectThemes } from "./dashboard-source/theme-index.ts";
import type { ParsedFile } from "./project-file.ts";
import { namedScript, type projectOwners } from "./project-owners.ts";
import type { Overlays } from "./project-references.ts";

type Definition = ParsedFile["definitions"][number] & { path: string };

type Sources = {
  ownership: Pick<ReturnType<typeof projectOwners>, "parents" | "area">;
  blueprintFiles: ReturnType<typeof inputFiles>["files"];
  reader: Parameters<typeof blueprintEntities>[0];
  textOf: (path: string) => Promise<string | undefined>;
};

// What is in the files of a project, once it is known what each file is for.
export async function projectContents(
  parsed: Map<string, ParsedFile>,
  { ownership: { parents, area }, blueprintFiles, reader, textOf }: Sources,
) {
  const themes = projectThemes();
  const scripts = scriptNavigation();
  const overlays: Overlays = new Map();
  const symbols: Flow[] = [];
  const classified = new Set<string>();
  const definitions: Definition[] = [];

  for (const [path, file] of parsed) {
    const owners = parents(path).map(({ link }) => link);
    const owner = owners[0]?.domain;
    // A file with two owners that do not agree says nothing for sure.
    if (
      file.area !== area(path) ||
      owners.some(
        (link) => link.domain !== owner || namedScript(link) !== file.named,
      )
    )
      continue;

    if (!file.shape.syntax?.length) classified.add(path);
    if (file.themes && owners.length <= 1) themes.add(path, file.themes);
    if (owners.length <= 1)
      for (const definition of file.definitions)
        definitions.push({ ...definition, path });
    if (file.blueprints?.items.length || blueprintFiles.has(path)) {
      const overlay = await blueprintEntities(
        reader,
        path,
        file,
        blueprintFiles,
        () => textOf(path),
      );
      if (overlay) overlays.set(path, overlay);
    }
    scripts.add(
      path,
      file.scripts,
      overlays.get(path)?.entities ?? file.entities,
      file.lines,
    );
    if (file.named) scripts.named(path);
    for (const symbol of file.symbols)
      symbols.push({
        ...symbol,
        path,
        from: file.lines.linePos(symbol.start),
        to: file.lines.linePos(symbol.end),
      });
  }

  return {
    dashboardThemes: themes.finish(),
    scripts,
    overlays,
    symbols,
    classified,
    definitions,
  };
}
