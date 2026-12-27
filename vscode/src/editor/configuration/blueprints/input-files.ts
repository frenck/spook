import type { Link, ParsedFile } from "../project.ts";
import type { BlueprintInstance } from "./inputs.ts";

type File = {
  owner: BlueprintInstance;
  keys?: BlueprintInstance["inputs"];
};

// Follow only edges the project has already resolved. The same mapping can
// serve multiple instances, but its selector is ambiguous if their blueprints
// differ or another consumer uses it for something else.
export function inputFiles(
  parsed: Map<string, ParsedFile>,
  parents: (path: string) => { path: string; link: Link }[],
  area: (path: string) => string | undefined,
  limited: boolean,
) {
  const files = new Map<string, File>();
  const uses = new Map<Link, File>();
  const owners = new Map<string, BlueprintInstance | undefined>();
  function owner(path: string): BlueprintInstance | undefined {
    if (owners.has(path)) return owners.get(path);
    owners.set(path, undefined);
    let result: BlueprintInstance | undefined;
    for (const { path: parent, link } of parents(path)) {
      if (link.tag !== "!include" || link.problem || link.targets.length !== 1)
        return;
      const file = parsed.get(parent);
      if (!file || file.area !== area(parent)) return;
      const next =
        file.shape.kind === "include"
          ? owner(parent)
          : file.blueprints?.items.find((i) => i.inputInclude === link.start);
      if (
        !next?.domain ||
        (result && (result.domain !== next.domain || result.path !== next.path))
      )
        return;
      result = next;
    }
    owners.set(path, result);
    return result;
  }

  if (!limited)
    for (const [path, file] of parsed) {
      if (file.shape.kind === "include" || area(path)) continue;
      const item = owner(path);
      if (!item) continue;
      const keys = file.shape.keys?.map(
        ({ name, start, end }) => [name, { start, end }] as const,
      );
      const entry: File = { owner: item, keys: keys && new Map(keys) };
      files.set(path, entry);
      function record(target: string) {
        for (const { path: parent, link } of parents(target)) {
          if (uses.has(link)) continue;
          uses.set(link, entry);
          if (parsed.get(parent)?.shape.kind === "include") record(parent);
        }
      }
      record(path);
    }
  return { files, uses };
}
