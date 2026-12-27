import { inputFiles } from "./blueprints/input-files.ts";
import { definitionPath } from "./blueprints/usage.ts";
import { dashboardNavigation } from "./dashboard-source/dashboard-index.ts";
import { findDashboardSource } from "./dashboard-source/dashboard-source.ts";
import { audit } from "./includes/audit.ts";
import { inferOwnership } from "./includes/ownership.ts";
import { includeProblems } from "./includes/problems.ts";
import type { Shape } from "./includes/shape.ts";
import {
  blueprintDomain,
  configuration,
  type ProjectFiles,
  type projectPaths,
  resolvePath,
  sourceReader,
} from "./paths.ts";
import { projectContents } from "./project-contents.ts";
import type { ParsedFile } from "./project-file.ts";
import { projectOwners } from "./project-owners.ts";
import { projectReferences } from "./project-references.ts";
import { type Link, projectScan } from "./project-scan.ts";
import { sentenceIndex } from "./sentence-files.ts";
import type { Include } from "./tags.ts";

export { configuration };
export type { Link, ParsedFile };

// Everything Spook knows about a configuration folder. First it reads the
// files along their includes, then it works out what each file is for, and
// only then it says what is in them.
export async function project(
  files: ProjectFiles,
  parsed = new Map<string, ParsedFile>(),
) {
  const scan = projectScan(files, parsed);
  const { links, paths } = scan;
  const { entry } = paths;

  let incomplete = false;
  if ((await entry(configuration))?.directory === false)
    await scan.read(configuration, { area: "root", named: false });
  const declarations = links.has(configuration)
    ? (parsed.get(configuration)?.dashboards ?? [])
    : [];
  const dashboards = new Set(declarations.map(({ file }) => file));
  for (const path of dashboards) {
    if (scan.limited) break;
    try {
      if ((await entry(path))?.directory === false)
        await scan.read(path, { area: "dashboard", named: false });
    } catch {
      // A missing or unreadable dashboard must not disable the rest of the project.
      incomplete = true;
    }
  }

  const ownership = projectOwners(links, dashboards);
  const { parents, domain, area } = ownership;
  for (const key of parsed.keys()) if (!links.has(key)) parsed.delete(key);

  if (!scan.limited) {
    // Only a resolved parent may assign ownership during this scan.
    for (const [path, refs] of links) {
      if (path === configuration) continue;
      for (const ref of refs) {
        delete ref.domain;
        delete ref.area;
      }
    }
    await inferOwnership(
      links,
      (path) => parsed.get(path)?.shape,
      (path) => scan.reindex(path, ownership.place(path)),
    );
  }

  const findings = audit(
    links,
    (path) => shapeBehind(path, parsed, links),
    scan.stop,
  );
  const blueprintInputs = inputFiles(
    parsed,
    parents,
    area,
    incomplete || scan.limited,
  );

  let readDefinition = files.read;
  const reader = {
    domain,
    async readBlueprint(path: string) {
      if (links.has(configuration) && (await paths.isBlueprint(path)))
        return readDefinition(path);
    },
  };
  if (files.home) {
    // It gives the blueprints together, and then the files with their inputs.
    const users = [...parsed].filter(
      ([path, { blueprints }]) =>
        blueprints?.items.length || blueprintInputs.files.has(path),
    );
    const used = users
      .flatMap(([path, { blueprints }]) =>
        (blueprints?.items ?? []).map(
          (item) => definitionPath({ data: reader, path }, item) ?? "",
        ),
      )
      .filter(blueprintDomain);
    await files.home.lookAhead(used);
    readDefinition = sourceReader(files, used.filter(files.home.versionOf));
    scan.needTexts(users.map(([path]) => path));
  }

  const {
    dashboardThemes,
    scripts,
    overlays,
    symbols,
    classified,
    definitions,
  } = await projectContents(parsed, {
    ownership,
    blueprintFiles: blueprintInputs.files,
    reader,
    textOf: scan.textOf,
  });
  scan.forgetTexts();
  readDefinition = files.read;

  // For a search that goes through all of these, in this order.
  function sourcesOf(paths: string[]) {
    const read = sourceReader(files, paths);
    return async (path: string) => {
      if (
        links.has(path) ||
        (dashboards.has(path) && (await entry(path))?.directory === false)
      )
        return read(path);
    };
  }

  const navigation = dashboardNavigation(declarations, (path) =>
    area(path) === "dashboard" && links.has(path)
      ? parsed.get(path)?.dashboard
      : undefined,
  );

  return {
    links,
    findings,
    includeProblems: includeProblems(parsed, parents),
    limited: incomplete || scan.limited,
    domain,
    area,
    // Reuse the ownership checks above, including reclassification after a
    // parent include changes. Do not retain source buffers for suggestions.
    conventionFacts(path: string) {
      const file = parsed.get(path);
      if (!file || !classified.has(path)) return;
      return {
        shape: file.shape.kind,
        scriptLayout: file.scriptLayout,
        patterns: file.patterns,
        notificationScripts: file.notificationScripts,
      };
    },
    sentenceFiles: sentenceIndex(files, area),
    blueprintInputs,
    async standalone(path: string) {
      const owner = area(path);
      if (
        !links.has(configuration) ||
        (owner !== "dashboard" && owner !== "sentences")
      )
        return false;
      return (await entry(path))?.directory === false;
    },
    dashboards: [...dashboards],
    ...navigation,
    dashboardThemes,
    dashboardId(file: string) {
      if (area(file) !== "dashboard" || !links.has(file)) return;
      const matches = declarations.filter((row) => row.file === file);
      if (matches.length === 1) return matches[0].path.slice(1);
    },
    dashboardViews(id: string) {
      const root = navigation
        .dashboardRoutes()
        .find((row) => row.path === "/" + id);
      return root ? parsed.get(root.file)?.viewNames : undefined;
    },
    readSource: (path: string) => sourcesOf([path])(path),
    sourceReader: sourcesOf,
    dashboardSource: (id: string) => findDashboardSource(files, id),
    isBlueprint: async (path: string) =>
      links.has(configuration) && paths.isBlueprint(path),
    blueprints: paths.blueprints,
    readBlueprint: reader.readBlueprint,
    suggestions: includeSuggestions(paths, links),
    definitions,
    symbols,
    ...projectReferences(parsed, scripts, symbols, overlays),
    parents,
    linePos: (path: string, offset: number) =>
      parsed.get(path)?.lines.linePos(offset),
    instanceIndex(path: string) {
      const file = parsed.get(path);
      // Cycles can prevent the cached index from being reclassified.
      if (file && file.area === area(path)) return file.blueprints;
    },
    missingPaths: (path: string) => parsed.get(path)?.missingPaths ?? [],
    missingSecretKeys: (path: string) =>
      parsed.get(path)?.missingSecretKeys ?? [],
    secretRefs: (path: string) => parsed.get(path)?.secrets ?? [],
  };
}

export type Project = Awaited<ReturnType<typeof project>>;

// A file can be nothing but an include. Follow those to what is behind them.
function shapeBehind(
  path: string,
  parsed: Map<string, ParsedFile>,
  links: Map<string, Link[]>,
): (Shape & { path: string }) | undefined {
  const seen = new Set<string>();
  while (!seen.has(path)) {
    seen.add(path);
    const root = parsed.get(path)?.shape;
    if (!root) return;
    if (root.kind !== "include") return { ...root, path };
    const refs = links.get(path);
    if (refs?.length !== 1 || refs[0].problem || refs[0].targets.length !== 1)
      return;
    path = refs[0].targets[0];
  }
}

// What can follow the part of a path that is there already.
function includeSuggestions(
  { entry, list }: ReturnType<typeof projectPaths>,
  links: Map<string, Link[]>,
) {
  return async (source: string, ref: Include) => {
    if (!links.has(source)) return [];
    const prefix = ref.path.slice(0, ref.path.lastIndexOf("/") + 1);
    const dir = resolvePath(source, prefix);
    if (dir === undefined || !(await entry(dir))?.directory) return [];
    return (await list(dir))
      .filter(
        (item) =>
          item.directory ||
          (!ref.directory &&
            /\.ya?ml$/i.test(item.name) &&
            (dir ? dir + "/" : "") + item.name !== source),
      )
      .map((item) => ({
        path: prefix + item.name + (item.directory ? "/" : ""),
        directory: item.directory,
      }));
  };
}
