import { parseDocument } from "yaml";

import { partLinks } from "../../dashboards/part-links.ts";
import { themeDeclarations } from "./theme-declarations.ts";

type Site = { name: string; start: number; end: number };
type Definition = ReturnType<typeof themeDeclarations>[number];
type FileThemes = { definitions?: Definition[]; uses?: Site[] };

export function fileThemes(
  text: string,
  area: string | undefined,
  path: string,
): FileThemes | undefined {
  if (!area) return;
  if (area === "dashboard") {
    if (!text.includes("theme")) return;
    const uses = partLinks(text)
      .filter((link) => link.kind === "theme")
      .map(({ value, start, end }) => ({ name: value, start, end }));
    return { uses };
  }
  if (!area.startsWith("themes") && !text.includes("themes")) return;
  const doc = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  if (doc.errors.length) return;
  return { definitions: themeDeclarations(doc.contents, area, path) };
}

export function projectThemes() {
  const declarations = new Map<
    string,
    (Definition & { file: string }) | undefined
  >();
  const links: (Site & { file: string })[] = [];
  return {
    add(file: string, entries: FileThemes) {
      for (const entry of entries.definitions ?? []) {
        declarations.set(
          entry.name,
          declarations.has(entry.name) ? undefined : { ...entry, file },
        );
      }
      for (const entry of entries.uses ?? []) links.push({ ...entry, file });
    },
    finish() {
      const themes = [...declarations.values()].filter(
        (item) => item !== undefined,
      );
      return {
        themes,
        locations(
          file: string,
          offset: number,
          mode: "definition" | "all" | "references",
        ) {
          const at = (site: Site & { file: string }) =>
            site.file === file && site.start <= offset && offset < site.end;
          const use = links.find(at);
          const target = use
            ? declarations.get(use.name)
            : mode !== "definition"
              ? themes.find(at)
              : undefined;
          if (!target) return [];
          if (mode === "definition") return [target];
          const refs = links.filter((link) => link.name === target.name);
          return mode === "all" ? [target, ...refs] : refs;
        },
      };
    },
  };
}
