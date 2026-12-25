import { buildCalls, type Flow } from "../navigation/script-calls.ts";
import type { scriptNavigation } from "../navigation/script-links.ts";
import type { scriptIdentities } from "../scripts/identities.ts";
import type { blueprintEntities } from "./blueprints/entity-references.ts";
import type { ParsedFile } from "./project-file.ts";

type Identities = ReturnType<typeof scriptIdentities>;

// The entities of files with blueprint inputs, where the selector of an input
// says whether its value is one.
export type Overlays = Map<
  string,
  NonNullable<Awaited<ReturnType<typeof blueprintEntities>>>
>;

// Who uses which entity and script, over all files.
export function projectReferences(
  parsed: ReadonlyMap<string, ParsedFile>,
  scripts: ReturnType<typeof scriptNavigation>,
  symbols: Flow[],
  overlays: Overlays,
) {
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

  const linkedCalls = new WeakMap<Identities, ReturnType<typeof buildCalls>>();
  let calls: ReturnType<typeof buildCalls> | undefined;

  return {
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
        if (file.scripts.some((link) => link.entity && link.invokes))
          return true;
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
  };
}
