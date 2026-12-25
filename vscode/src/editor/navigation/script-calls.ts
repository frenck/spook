import type { ConfigurationSymbol } from "./configuration-symbols.ts";
import type { IndexedLink } from "./script-links.ts";
import type { scriptIdentities } from "../scripts/identities.ts";

type Identities = ReturnType<typeof scriptIdentities>;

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
  identities?: Identities,
) {
  const incoming: Calls = new Map();
  const outgoing: Calls = new Map();
  const definitions = new Map<string, Flow | undefined>();
  const files = new Map<string, Flow[]>();
  const targets = new Set<string>();
  function resolve(link: IndexedLink) {
    const action =
      link.entity && identities ? identities.action(link.id) : link.id;
    return action ? definitions.get(action) : undefined;
  }
  for (const item of symbols) {
    if (item.kind === "script" && item.id)
      definitions.set(item.id, definitions.has(item.id) ? undefined : item);
    const group = files.get(item.path) ?? [];
    group.push(item);
    files.set(item.path, group);
  }
  const byStart = (a: { start: number }, b: { start: number }) =>
    a.start - b.start;
  for (const [path, group] of files) {
    // Both come in the order of the integrations, and packages after the rest,
    // wherever they are in the file.
    const owners = [...group].sort(byStart);
    let i = 0;
    for (const link of [...links(path)].sort(byStart)) {
      if (link.entity) targets.add(link.id);
      if (!link.invokes) continue;
      while (i < owners.length && owners[i].end <= link.start) i++;
      const caller = owners[i];
      const target = resolve(link);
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
    if (link) return resolve(link);
    return files
      .get(path)
      ?.find((item) => item.start <= offset && offset < item.end);
  }
  // The ownership cache can expire during an open hierarchy. Only changes
  // to the scripts referenced by this graph invalidate its edges.
  function valid(next?: Identities) {
    if (next === identities) return true;
    if (!next || !identities) return false;
    for (const id of targets)
      if (next.action(id) !== identities.action(id)) return false;
    return true;
  }
  return { at, incoming, outgoing, valid };
}
