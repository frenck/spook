import type { Link } from "../project.ts";
import type { Shape } from "./shape.ts";

// Wait for all parents before inferring a context. Nodes in a cycle and their
// descendants cannot be ordered and therefore never forward an ownership guess.
function orderedParents(links: Map<string, Link[]>) {
  const parents = new Map<string, Link[]>();
  for (const refs of links.values()) {
    for (const link of refs) {
      for (const target of link.targets) {
        const owners = parents.get(target);
        if (owners) owners.push(link);
        else parents.set(target, [link]);
      }
    }
  }
  const pending = new Map<string, number>();
  const ordered: string[] = [];
  for (const path of links.keys()) {
    const count = parents.get(path)?.length;
    if (count) pending.set(path, count);
    else ordered.push(path);
  }
  for (const path of ordered) {
    for (const link of links.get(path) ?? []) {
      for (const target of link.targets) {
        const count = pending.get(target);
        if (count === 1) ordered.push(target);
        if (count) pending.set(target, count - 1);
      }
    }
  }
  return { parents, ordered, pending };
}

function context(link: Link) {
  // A directory reports a single problem for all its children. Only
  // scanned, acyclic targets reach this point, even if a sibling failed.
  if (link.problem && !link.directory) return;
  if (link.tag === "!include_dir_named") {
    // Except for packages, the including filename supplies a key that would
    // change if we treated the forwarded file as another named include.
    if (link.area === "packages") return { domain: undefined, area: "package" };
    return;
  }
  if (link.domain || link.area) return { domain: link.domain, area: link.area };
}

export async function inferOwnership(
  links: Map<string, Link[]>,
  shapeFor: (path: string) => Shape | undefined,
  prepare?: (path: string) => Promise<void>,
): Promise<void> {
  const { parents, ordered, pending } = orderedParents(links);
  for (const path of ordered) {
    if (prepare) await prepare(path);
    const refs = links.get(path);
    const owners = parents.get(path);
    if (!owners || !refs?.length) continue;
    const owner = context(owners[0]);
    if (
      !owner ||
      !owners.every((link) => {
        const other = context(link);
        return (
          other && other.domain === owner.domain && other.area === owner.area
        );
      })
    )
      continue;
    const shape = shapeFor(path);
    const forwarding = shape?.kind === "include" && refs.length === 1;
    const list =
      shape?.kind === "list" &&
      (owner.domain === "automation" ||
        owner.domain === "template" ||
        owner.area === "scene");
    if (!forwarding && !list) continue;
    for (const link of refs) {
      if (
        link.problem ||
        link.area ||
        link.domain ||
        link.targets.some((target) => pending.get(target))
      )
        continue;
      if (!forwarding && !(link.rootItem && link.tag === "!include")) continue;
      if (owner.domain) link.domain = owner.domain;
      if (owner.area) link.area = owner.area;
    }
  }
}
