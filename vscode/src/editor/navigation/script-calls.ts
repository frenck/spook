import type { ConfigurationSymbol } from "./configuration-symbols.ts";
import type { IndexedLink } from "./script-links.ts";

export type Flow = ConfigurationSymbol &
  Pick<IndexedLink, "from" | "to"> & { path: string };
type Calls = Map<Flow, Map<Flow, IndexedLink[]>>;

function connect(graph: Calls, source: Flow, target: Flow, link: IndexedLink) {
  const neighbors = graph.get(source) ?? new Map<Flow, IndexedLink[]>();
  const sites = neighbors.get(target) ?? [];
  sites.push(link);
  neighbors.set(target, sites);
  graph.set(source, neighbors);
}

// Build only when Call Hierarchy is requested. Keep one edge per pair of
// documents with all the source ranges, including recursive calls.
export function buildCalls(
  symbols: Flow[],
  links: (path: string) => IndexedLink[],
) {
  const incoming: Calls = new Map();
  const outgoing: Calls = new Map();
  const definitions = new Map<string, Flow | undefined>();
  const files = new Map<string, Flow[]>();
  for (const item of symbols) {
    if (item.kind === "script" && item.id)
      definitions.set(item.id, definitions.has(item.id) ? undefined : item);
    const group = files.get(item.path) ?? [];
    group.push(item);
    files.set(item.path, group);
  }
  for (const [path, owners] of files) {
    let i = 0;
    for (const link of links(path)) {
      if (!link.invokes) continue;
      while (i < owners.length && owners[i].end <= link.start) i++;
      const caller = owners[i];
      const target = definitions.get(link.id);
      if (
        !target ||
        !caller ||
        link.start < caller.start ||
        link.end > caller.end
      )
        continue;
      connect(incoming, target, caller, link);
      connect(outgoing, caller, target, link);
    }
  }
  function at(path: string, offset: number) {
    const link = links(path).find((l) => l.start <= offset && offset <= l.end);
    if (link) return definitions.get(link.id);
    return files
      .get(path)
      ?.find((item) => item.start <= offset && offset < item.end);
  }
  return { at, incoming, outgoing };
}
