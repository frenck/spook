import { blueprintDomain, configuration, type Domain } from "./paths.ts";
import type { Link } from "./project-scan.ts";

// The place of a file in the configuration, which says how to read it.
export type Place = {
  domain?: Domain;
  // Such as root, package, dashboard or script. With :named behind it, the
  // filename is the key.
  area?: string;
  // Whether it is one script, with the filename as its ID.
  named: boolean;
};

function sectionFor(link: Link) {
  if (link.area === "packages" && link.tag === "!include_dir_named")
    return "package";
  if (link.area && link.tag === "!include_dir_named")
    return link.area + ":named";
  return link.area;
}

export function namedScript(link: Link) {
  return link.domain === "script" && link.tag === "!include_dir_named";
}

export function placeOf(link: Link): Place {
  return {
    domain: link.domain,
    area: sectionFor(link),
    named: namedScript(link),
  };
}

// Ask only after every file is read. The answers follow the links, which can
// still get another place while the owners are worked out.
export function projectOwners(
  links: ReadonlyMap<string, Link[]>,
  dashboards: ReadonlySet<string>,
) {
  const incoming = new Map<string, { path: string; link: Link }[]>();
  for (const [path, refs] of links) {
    for (const link of refs) {
      for (const target of link.targets) {
        const owners = incoming.get(target) ?? [];
        owners.push({ path, link });
        incoming.set(target, owners);
      }
    }
  }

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

  function area(path: string) {
    if (path === configuration) return "root";
    if (!links.has(configuration)) return;
    const owners = parents(path);
    if (!owners.length) {
      if (dashboards.has(path)) return "dashboard";
      if (
        /^custom_sentences\/[a-zA-Z0-9_-]+\/(?:[^/]+\/)*[^/]+\.yaml$/.test(path)
      )
        return "sentences";
      return;
    }
    const contexts = new Set(owners.map(({ link }) => sectionFor(link)));
    if (contexts.size === 1) return contexts.values().next().value;
  }

  function place(path: string): Place {
    const section = area(path);
    return {
      domain: domain(path),
      area: section,
      named: section === "script:named",
    };
  }

  return { parents, domain, area, place };
}
