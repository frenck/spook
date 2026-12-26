import { t } from "../../../i18n.ts";
import type { Link } from "../project.ts";
import type { Shape } from "./shape.ts";

type Location = { path: string; start: number; end: number };

export type Finding = {
  code: "include.shape" | "include.collision";
  message: string;
  source: string;
  link: Link;
  locations: Location[];
};

const merges = new Map([
  ["!include_dir_merge_named", "mapping"],
  ["!include_dir_merge_list", "list"],
]);

export function audit(
  links: ReadonlyMap<string, Link[]>,
  shapeFor: (path: string) => (Shape & { path?: string }) | undefined,
  onLimit?: () => void,
): Finding[] {
  const findings: Finding[] = [];
  function limited() {
    onLimit?.();
    return findings;
  }

  // A directory may be merged repeatedly through different links. Bound key
  // visits as well as diagnostics, even if every mapping key is unique.
  let remaining = 50_000;
  for (const [source, references] of links) {
    if (--remaining < 0) return limited();
    for (const link of references) {
      if (--remaining < 0) return limited();
      const named = link.tag === "!include_dir_named";
      const expected = merges.get(link.tag);
      if (link.problem || !link.directory || (!named && !expected)) continue;

      const groups = new Map<string, Location[]>();
      function record(name: string, location: Location) {
        const previous = groups.get(name);
        if (previous) previous.push(location);
        else groups.set(name, [location]);
      }

      const seen = new Set<string>();
      for (const path of link.targets) {
        if (--remaining < 0) return limited();
        if (seen.has(path)) continue;
        seen.add(path);
        const shape = shapeFor(path);
        if (!shape || shape.kind === "unknown" || shape.kind === "include")
          continue;
        const { start, end } = shape;
        const target = shape.path ?? path;
        if (named) {
          // Even an empty file contributes a mapping under its own basename.
          const name = path.slice(path.lastIndexOf("/") + 1, -".yaml".length);
          record(
            name,
            target === path ? { path, start, end } : { path, start: 0, end: 0 },
          );
          continue;
        }
        if (shape.kind === "empty" || !expected) continue;
        if (shape.kind !== expected) {
          findings.push({
            source,
            link,
            code: "include.shape",
            message: t(
              "Home Assistant ignores this {0} because {1} expects a {2}.",
              t(shape.kind),
              link.tag,
              t(expected),
            ),
            locations: [{ path: target, start, end }],
          });
          if (findings.length >= 100) return limited();
          continue;
        }
        if (expected !== "mapping") continue;
        const keys = new Set<string>();
        for (const key of shape.keys ?? []) {
          if (--remaining < 0) return limited();
          if (keys.has(key.name)) continue;
          keys.add(key.name);
          record(key.name, { path: target, start: key.start, end: key.end });
        }
      }

      for (const locations of groups.values()) {
        if (locations.length < 2) continue;
        findings.push({
          source,
          link,
          code: "include.collision",
          message: named
            ? t(
                "Multiple files have the same filename. Home Assistant keeps only one entry for that name.",
              )
            : t(
                "Multiple files define the same top-level key. Home Assistant keeps only one entry for that key.",
              ),
          locations,
        });
        if (findings.length >= 100) return limited();
      }
    }
  }
  return findings;
}
