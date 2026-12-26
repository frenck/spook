import { dashboardIndex } from "../dashboards/dashboard-routes.ts";
import { viewDeclarations } from "../dashboards/navigation-problems.ts";
import { configurationIndex } from "../navigation/configuration-symbols.ts";
import { entityDefinitions } from "../navigation/entities/definitions.ts";
import { instanceIndex } from "./blueprints/inputs.ts";
import { dashboardDeclarations } from "./dashboard-source/dashboard-source.ts";
import { fileThemes } from "./dashboard-source/theme-index.ts";
import { type Shape, shape } from "./includes/shape.ts";
import { configuration } from "./paths.ts";
import type { Place } from "./project-owners.ts";
import type { ConfigurationDocument } from "./sections.ts";
import { readTags } from "./tags.ts";

// What is found in one file. It is kept until the file changes, or until
// another file includes it in another place.
export type ParsedFile = {
  themes?: ReturnType<typeof fileThemes>;
  shape: Shape;
  length: number;
  dashboards: ReturnType<typeof dashboardDeclarations>;
  dashboard?: ReturnType<typeof dashboardIndex>;
  viewNames?: ReturnType<typeof viewDeclarations>;
  definitions: ReturnType<typeof entityDefinitions>;
  blueprints: ReturnType<typeof instanceIndex>;
  // Every script its text names, and whether a template can import a macro.
  scriptNames: ReadonlySet<string>;
  macros: boolean;
  // Which version a home gave.
  version?: string;
} & Place &
  ReturnType<typeof readTags> &
  ReturnType<typeof configurationIndex>;

export function indexFile(
  path: string,
  text: string,
  { domain, area, named }: Place,
  open: ConfigurationDocument | undefined,
): ParsedFile {
  const structure = shape(text);
  // Never kept: what is stored of a file is only what is found in it.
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
    domain,
    named,
    ...configurationIndex(
      text,
      domain ??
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
