import { t } from "../../i18n.ts";
import { fileThemes, projectThemes } from "./dashboard-source/theme-index.ts";
import { blueprintEntities } from "./blueprints/entity-references.ts";
import { inputFiles } from "./blueprints/input-files.ts";
import { viewDeclarations } from "../dashboards/navigation-problems.ts";
import { entityDefinitions } from "../navigation/entities/definitions.ts";
import { includeProblems } from "./includes/problems.ts";
import { audit } from "./includes/audit.ts";
import { shape, type Shape } from "./includes/shape.ts";
import { inferOwnership } from "./includes/ownership.ts";
import {
  dashboardDeclarations,
  findDashboardSource,
} from "./dashboard-source/dashboard-source.ts";
import { dashboardIndex } from "../dashboards/dashboard-routes.ts";
import { dashboardNavigation } from "./dashboard-source/dashboard-index.ts";
import { buildCalls, type Flow } from "../navigation/script-calls.ts";
import { configurationIndex } from "../navigation/configuration-symbols.ts";
import type { scriptIdentities } from "../scripts/identities.ts";
import { scriptNavigation } from "../navigation/script-links.ts";
import { instanceIndex } from "./blueprints/inputs.ts";
import { readTags, type Include } from "./tags.ts";
import {
  phraseDeclarations,
  type PhraseDeclaration,
} from "./authoring/phrases.ts";

import {
  configuration,
  projectPaths,
  resolvePath,
  blueprintDomain,
  type ProjectFiles,
  type Domain,
} from "./paths.ts";
type Identities = ReturnType<typeof scriptIdentities>;

export type Link = Include & { targets: string[]; problem?: string };
export { configuration };

export type ParsedFile = {
  themes?: ReturnType<typeof fileThemes>;
  shape: Shape;
  length: number;
  area?: string;
  dashboards: ReturnType<typeof dashboardDeclarations>;
  dashboard?: ReturnType<typeof dashboardIndex>;
  viewNames?: ReturnType<typeof viewDeclarations>;
  domain?: Domain;
  named: boolean;
  definitions: ReturnType<typeof entityDefinitions>;
  blueprints: ReturnType<typeof instanceIndex>;
  // Every script its text names, and whether a template can import a macro.
  scriptNames: ReadonlySet<string>;
  macros: boolean;
} & ReturnType<typeof readTags> &
  ReturnType<typeof configurationIndex>;

type SentenceFile = { path: string; declarations: PhraseDeclaration[] };
type SentenceFiles = { files: SentenceFile[]; limited: boolean };
const sentenceLimit = 128;

// Keep this index separate from includes. Assist loads one language tree at
// a time, and only a sentence reference needs to read its siblings.
function sentenceIndex(
  files: ProjectFiles,
  area: (path: string) => string | undefined,
) {
  async function language(base: string) {
    const paths = projectPaths(files);
    const candidates: string[] = [];
    let remaining = 4_000_000;
    let limited = false;
    try {
      if ((await paths.entry(base))?.directory)
        await paths.expand(base, candidates);
    } catch {
      limited = true;
    }
    const siblings = candidates.filter((path) => area(path) === "sentences");
    const cache = new Map<string, Promise<SentenceFile | undefined>>();
    async function read(path: string) {
      try {
        const text = await files.read(path);
        remaining -= text.length;
        if (text.length > 1_000_000 || remaining < 0) {
          limited = true;
          return;
        }
        return { path, declarations: phraseDeclarations(text) };
      } catch {
        limited = true;
      }
    }
    return async (current: string) => {
      const results: SentenceFile[] = [];
      if (!siblings.includes(current)) return { files: results, limited: true };
      let visited = 0;
      for (const path of siblings) {
        if (path === current) continue;
        if (++visited > sentenceLimit) break;
        if (!cache.has(path)) {
          if (remaining < 0) continue;
          cache.set(path, read(path));
        }
        const file = await cache.get(path);
        if (file) results.push(file);
      }
      return {
        files: results,
        limited: limited || paths.limited || visited > sentenceLimit,
      };
    };
  }
  const languages = new Map<string, ReturnType<typeof language>>();
  return async (path: string): Promise<SentenceFiles> => {
    const base = /^custom_sentences\/[a-zA-Z0-9_-]+(?=\/)/.exec(path)?.[0];
    if (!base || area(path) !== "sentences" || resolvePath("", path) !== path)
      return { files: [], limited: false };
    if (!languages.has(base)) languages.set(base, language(base));
    const lookup = await languages.get(base)!;
    return lookup(path);
  };
}

export function project(
  files: ProjectFiles,
  parsed = new Map<string, ParsedFile>(),
) {
  const paths = projectPaths(files);
  const { entry, expand, list } = paths;
  const links = new Map<string, Link[]>();
  let characters = 0;
  let edges = 0;
  let limited = false;

  async function resolve(source: string, link: Link) {
    const path = resolvePath(source, link.path);
    if (path === undefined) {
      link.problem = t("Spook skips hidden, private and external paths.");
      return;
    }
    const target = await entry(path);
    if (limited || paths.limited) return;
    if (!target) {
      link.problem = link.directory
        ? t(
            "Include directory not found or unavailable. A missing directory contributes no entries.",
          )
        : t("Include target not found or unavailable.");
    } else if (
      target.directory !== link.directory ||
      (!target.directory && link.path.endsWith("/"))
    ) {
      link.problem = link.directory
        ? t("Expected a directory.")
        : t("Expected a YAML file.");
    } else if (link.directory) {
      await expand(path, link.targets);
    } else if (/\.ya?ml$/i.test(path)) {
      link.targets.push(path);
    } else link.problem = t("Spook only follows YAML files.");
  }

  function sectionFor(link: Link) {
    if (link.area === "packages" && link.tag === "!include_dir_named")
      return "package";
    if (link.area && link.tag === "!include_dir_named")
      return link.area + ":named";
    return link.area;
  }

  function namedScript(link: Link) {
    return link.domain === "script" && link.tag === "!include_dir_named";
  }

  function index(
    path: string,
    text: string,
    owner: Domain | undefined,
    named: boolean,
    area: string | undefined,
  ): ParsedFile {
    const structure = shape(text);
    // Never kept: what is stored of a file is only what is found in it.
    const open = files.open?.(path);
    const doc =
      open?.getText() === text ? open : { version: 1, getText: () => text };
    const file = {
      shape: structure,
      themes:
        structure.kind === "mapping" ? fileThemes(text, area, path) : undefined,
      viewNames:
        area === "dashboard" && structure.kind === "mapping"
          ? viewDeclarations(text)
          : undefined,
      dashboard:
        area === "dashboard" && structure.kind === "mapping"
          ? dashboardIndex(text)
          : undefined,
      length: text.length,
      area,
      dashboards:
        path === configuration && text.includes("lovelace")
          ? dashboardDeclarations(text)
          : [],
      domain: owner,
      named,
      ...configurationIndex(
        text,
        owner ??
          (area === "package" || area === "root"
            ? undefined
            : (area ?? "fragment")),
        path,
        named,
      ),
      definitions: entityDefinitions(doc, area, path),
      blueprints: instanceIndex(text, area ?? "fragment"),
      scriptNames: new Set(text.match(/\bscript\.[a-z0-9_]+/g)),
      macros: text.includes(".jinja"),
      ...(text.includes("!include") || text.includes("!secret")
        ? readTags(text, undefined, area ?? "fragment")
        : { includes: [], secrets: [] }),
    };
    // The symbol index skips files without entity-like words. Directory
    // includes still need line positions for Find References.
    if (!file.lines.lineStarts.length) {
      file.lines.addNewLine(0);
      for (const match of text.matchAll(/\n/g))
        file.lines.addNewLine(match.index + 1);
    }
    return file;
  }

  // Only keep fresh buffers until this scan has resolved every owner.
  const buffers = new Map<string, string>();
  const active = new Set<string>();
  async function scan(
    path: string,
    owner?: Domain,
    named = false,
    area?: string,
  ) {
    if (links.has(path) || limited) return;
    if (links.size >= 512) {
      limited = true;
      return;
    }
    let file = parsed.get(path);
    if (!file) {
      const text = await files.read(path);
      if (text.length > 1_000_000 || characters + text.length > 4_000_000) {
        limited = true;
        return;
      }
      buffers.set(path, text);
      file = index(path, text, owner, named, area);
      parsed.set(path, file);
    }
    characters += file.length;
    if (characters > 4_000_000) {
      limited = true;
      return;
    }
    const refs: Link[] = file.includes.map((ref) => ({ ...ref, targets: [] }));
    links.set(path, refs);
    active.add(path);
    for (const link of refs) {
      if (limited || paths.limited) break;
      try {
        await resolve(path, link);
        edges += Math.max(1, link.targets.length);
        if (edges > 4096) {
          limited = true;
          break;
        }
        for (const [i, target] of link.targets.entries()) {
          // Only overlap I/O. Visit in order so cycles, budgets and ownership
          // remain independent of the order in which the requests finish.
          if (!parsed.has(target) && links.size < 512)
            files.prefetch?.(link.targets, i);
          if (active.has(target)) {
            link.problem = t("Circular include through {0}.", target);
          } else {
            // A broken sibling must not hide valid files in a directory include.
            try {
              await scan(
                target,
                link.domain,
                namedScript(link),
                sectionFor(link),
              );
            } catch {
              link.problem = t("Could not read {0}.", target);
            }
          }
          if (limited || paths.limited) break;
        }
      } catch {
        link.problem = t("Could not read the included YAML.");
      }
    }
    active.delete(path);
  }

  async function suggestions(source: string, ref: Include) {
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
  }

  const incoming = new Map<string, { path: string; link: Link }[]>();
  function parents(target: string) {
    return incoming.get(target) ?? [];
  }

  function domain(path: string): Domain | undefined {
    const declared = blueprintDomain(path);
    if (declared) return declared;
    const owners = parents(path);
    const first = owners[0]?.link;
    // The same domain can expect different shapes, such as a script
    // dictionary and a single script named by its filename.
    if (
      first?.domain &&
      owners.every(
        ({ link }) =>
          link.domain === first.domain &&
          sectionFor(link) === sectionFor(first),
      )
    )
      return first.domain;
  }

  const scripts = scriptNavigation();
  const overlays = new Map<
    string,
    NonNullable<Awaited<ReturnType<typeof blueprintEntities>>>
  >();
  function entities(path: string, file: ParsedFile) {
    return overlays.get(path)?.entities ?? file.entities;
  }
  function entityReferences(
    id: string,
    identities?: Identities,
  ): ReturnType<typeof scripts.references> {
    if (id.startsWith("script.")) {
      const action = identities ? identities.action(id) : id;
      return action ? scripts.references(action, "references", identities) : [];
    }
    const hits = [];
    for (const [path, file] of parsed) {
      for (const ref of entities(path, file)) {
        if (ref.id !== id) continue;
        hits.push({
          path,
          start: file.lines.linePos(ref.start),
          end: file.lines.linePos(ref.start + id.length),
        });
      }
    }
    return hits;
  }

  function entityLocations(path: string, offset: number) {
    const file = parsed.get(path);
    if (!file) return [];
    const ref = entities(path, file).find(
      ({ start, id }) => start <= offset && offset <= start + id.length,
    );
    // The script provider also handles declarations and calls.
    if (!ref || ref.id.startsWith("script.")) return [];
    return entityReferences(ref.id);
  }

  function resolvedShape(path: string): (Shape & { path: string }) | undefined {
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

  async function load() {
    let incomplete = false;
    if ((await entry(configuration))?.directory === false)
      await scan(configuration, undefined, false, "root");
    const declarations = links.has(configuration)
      ? (parsed.get(configuration)?.dashboards ?? [])
      : [];
    const dashboards = new Set(declarations.map(({ file }) => file));
    for (const path of dashboards) {
      if (limited || paths.limited) break;
      try {
        if ((await entry(path))?.directory === false)
          await scan(path, undefined, false, "dashboard");
      } catch {
        // A missing or unreadable dashboard must not disable the rest of the project.
        incomplete = true;
      }
    }
    for (const [path, refs] of links) {
      for (const link of refs) {
        for (const target of link.targets) {
          const owners = incoming.get(target) ?? [];
          owners.push({ path, link });
          incoming.set(target, owners);
        }
      }
    }
    for (const key of parsed.keys()) if (!links.has(key)) parsed.delete(key);
    // A cached child may have a new owner after just its parent changed.
    // Reclassify its outgoing links before propagating to the next level.
    async function prepare(path: string) {
      let file = parsed.get(path);
      if (!file) return;
      const owner = domain(path);
      const section = area(path);
      const named = section === "script:named";
      const refs = links.get(path)!;
      if (
        file.domain !== owner ||
        file.area !== section ||
        file.named !== named
      ) {
        const text =
          buffers.get(path) ?? (await files.read(path).catch(() => undefined));
        if (text === undefined || text.length !== file.length) {
          limited = true;
          parsed.delete(path);
          return;
        }
        file = index(path, text, owner, named, section);
        // The text may change on disk between collecting edges and reindexing.
        if (
          file.includes.length !== refs.length ||
          file.includes.some(
            (ref, i) =>
              ref.tag !== refs[i].tag ||
              ref.path !== refs[i].path ||
              ref.start !== refs[i].start ||
              ref.end !== refs[i].end,
          )
        ) {
          limited = true;
          parsed.delete(path);
          return;
        }
        parsed.set(path, file);
      }
      for (const [i, ref] of file.includes.entries()) {
        refs[i].area = ref.area;
        refs[i].domain = ref.domain;
      }
    }
    if (!limited && !paths.limited) {
      // Only a resolved parent may assign ownership during this scan.
      for (const [path, refs] of links) {
        if (path === configuration) continue;
        for (const ref of refs) {
          delete ref.domain;
          delete ref.area;
        }
      }
      await inferOwnership(links, (path) => parsed.get(path)?.shape, prepare);
    }
    const findings = audit(links, resolvedShape, () => {
      limited = true;
    });
    const blueprintInputs = inputFiles(
      parsed,
      parents,
      area,
      incomplete || limited || paths.limited,
    );
    const reader = {
      domain,
      async readBlueprint(path: string) {
        if (links.has(configuration) && (await paths.isBlueprint(path)))
          return files.read(path);
      },
    };
    const themes = projectThemes();
    const symbols: Flow[] = [];
    const classified = new Set<string>();
    const definitions: (ParsedFile["definitions"][number] & {
      path: string;
    })[] = [];
    for (const [path, file] of parsed) {
      const owners = parents(path).map(({ link }) => link);
      const owner = owners[0]?.domain;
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
      if (file.blueprints?.items.length || blueprintInputs.files.has(path)) {
        const overlay = await blueprintEntities(
          reader,
          path,
          file,
          blueprintInputs.files,
          async () =>
            buffers.get(path) ?? files.read(path).catch(() => undefined),
        );
        if (overlay) overlays.set(path, overlay);
      }
      scripts.add(path, file.scripts, entities(path, file), file.lines);
      if (file.named) scripts.named(path);
      for (const symbol of file.symbols)
        symbols.push({
          ...symbol,
          path,
          from: file.lines.linePos(symbol.start),
          to: file.lines.linePos(symbol.end),
        });
    }
    buffers.clear();
    function area(path: string) {
      if (path === configuration) return "root";
      if (!links.has(configuration)) return;
      const owners = parents(path);
      if (!owners.length) {
        if (dashboards.has(path)) return "dashboard";
        if (
          /^custom_sentences\/[a-zA-Z0-9_-]+\/(?:[^/]+\/)*[^/]+\.yaml$/.test(
            path,
          )
        )
          return "sentences";
        return;
      }
      const contexts = new Set(owners.map(({ link }) => sectionFor(link)));
      if (contexts.size === 1) return contexts.values().next().value;
    }
    const navigation = dashboardNavigation(declarations, (path) =>
      area(path) === "dashboard" && links.has(path)
        ? parsed.get(path)?.dashboard
        : undefined,
    );
    const linkedCalls = new WeakMap<
      Identities,
      ReturnType<typeof buildCalls>
    >();
    let calls: ReturnType<typeof buildCalls> | undefined;
    return {
      links,
      findings,
      includeProblems: includeProblems(parsed, parents),
      limited: incomplete || limited || paths.limited,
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
      referenceRole(path: string, line: number, col: number) {
        const file = parsed.get(path);
        if (!file) return;
        const offset = file.lines.lineStarts[line - 1] + col - 1;
        return (
          file.roles.get(offset) ??
          (overlays.get(path)?.inputs.some((ref) => ref.start === offset)
            ? "Blueprint input"
            : undefined)
        );
      },
      blueprintEntities(path: string) {
        return overlays.get(path)?.inputs ?? [];
      },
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
      dashboardThemes: themes.finish(),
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
      async readSource(path: string) {
        if (
          links.has(path) ||
          (dashboards.has(path) && (await entry(path))?.directory === false)
        )
          return files.read(path);
      },
      dashboardSource: (id: string) => findDashboardSource(files, id),
      isBlueprint: async (path: string) =>
        links.has(configuration) && paths.isBlueprint(path),
      blueprints: paths.blueprints,
      readBlueprint: reader.readBlueprint,
      suggestions,
      definitions,
      symbols,
      calls(identities?: Identities) {
        const cached = identities ? linkedCalls.get(identities) : calls;
        if (cached) return cached;
        const graph = buildCalls(
          symbols,
          (path) => parsed.get(path)?.scripts ?? [],
          identities,
        );
        if (identities) linkedCalls.set(identities, graph);
        else calls = graph;
        return graph;
      },
      documentEntities(path: string) {
        const file = parsed.get(path);
        if (!file) return [];
        const uses = new Map(
          entities(path, file).map(({ start, id }) => [start, id]),
        );
        for (const link of file.scripts)
          if (!link.definition) uses.set(link.start, link.id);
        return Array.from(uses, ([start, id]) => ({ start, id }));
      },
      entityReferences,
      entityLocations,
      scriptDefinitions: (action: string) =>
        scripts.references(action, "definition"),
      scriptLinkAt: scripts.at,
      scriptLocations: scripts.locations,
      hasScriptLaunches() {
        for (const file of parsed.values())
          if (file.scripts.some((link) => link.launch)) return true;
        return false;
      },
      scriptCallerPaths(action: string) {
        const paths: string[] = [];
        for (const [path, file] of parsed)
          if (file.scripts.some((link) => link.invokes && link.id === action))
            paths.push(path);
        return paths;
      },
      // The files worth reading to find who uses something. The revision of one
      // is another object as soon as its text changes.
      macroFiles: () =>
        [...parsed].filter(([, file]) => file.macros).map(([path]) => path),
      scriptFiles: (ids: string[]) =>
        [...parsed]
          .filter(([, file]) => ids.some((id) => file.scriptNames.has(id)))
          .map(([path]) => path),
      revision: (path: string): object | undefined => parsed.get(path),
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
  return load();
}
export type Project = Awaited<ReturnType<typeof project>>;
