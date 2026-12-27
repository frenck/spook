import { type CompletionSource, yamlSelector } from "../completion/source.ts";
import { scratchFolder, scratchScheme } from "../scratchpad/address.ts";
import { jinjaPosition, scalarAt } from "./template-position.ts";

// Macros other templates import. Home Assistant reads them from this folder.
// A scratch is a template as well, without a file.
export const jinjaFiles = [
  { pattern: "**/custom_templates/**/*.jinja" },
  { scheme: scratchScheme },
];
export const templateSelector = [...yamlSelector, ...jinjaFiles];

export function isJinjaFile(path: string) {
  return (
    /\/custom_templates\/.*\.jinja$/.test(path) ||
    path.startsWith(scratchFolder)
  );
}

type Source = Pick<CompletionSource, "text" | "jinja">;

// The template around the cursor, without its YAML quotes. A .jinja file is
// one template from start to end.
export function templateAround({ text, jinja }: Source, cursor: number) {
  if (!jinja) return scalarAt(text, cursor);
  const offsets = Array.from({ length: text.length + 1 }, (_, at) => at);
  return { source: text, offsets, at: cursor, yamlQuote: undefined };
}

export function templatePosition(source: Source, cursor: number) {
  return source.jinja
    ? jinjaPosition(
        source.text,
        cursor,
        undefined,
        templateAround(source, cursor),
      )
    : jinjaPosition(source.text, cursor);
}
