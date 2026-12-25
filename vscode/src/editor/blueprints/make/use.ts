import { isMap, parseDocument, type YAMLMap } from "yaml";

import { placeholders } from "../../configuration/tags.ts";
import type { Edit } from "../../yaml/spans.ts";
import { yamlText } from "../../yaml/write.ts";
import type { Made } from "./blueprint.ts";
import { useOf } from "./proof.ts";
import { secretsAsTags, type Source, writtenValue } from "./source.ts";

// Puts the blueprint in the place of what it was made from, in the text that is
// in the editor. That can be a part of a file, further to the right.
export function useEdit(
  written: string,
  source: Source,
  path: string,
  made: Made,
): Edit | undefined {
  const document = parseDocument(written, {
    stringKeys: true,
    customTags: placeholders,
    logLevel: "error",
    prettyErrors: false,
  });
  if (document.errors.length || !isMap(document.contents)) return;
  const root = document.contents as YAMLMap;
  if (!root.range) return;

  const [start, stop] = root.range;
  const end = written.slice(0, stop).trimEnd().length;
  const id: unknown = root.get("id");
  const { use_blueprint: use, ...own } = useOf(source, path, made);

  const { input } = use as { input: Record<string, unknown> };
  const inputs = Object.entries(input).map(([name, value]) => [
    name,
    writtenValue(value),
  ]);
  const text = yamlText(
    {
      ...(id !== undefined && { id }),
      ...own,
      use_blueprint: { path, input: Object.fromEntries(inputs) },
    },
    { lineWidth: 0, aliasDuplicateObjects: false },
  );
  const column = start - (written.lastIndexOf("\n", start - 1) + 1);
  const lines = secretsAsTags(text).trimEnd().split("\n");
  const placed = lines
    .map((line, index) => (index && line ? " ".repeat(column) + line : line))
    .join("\n");
  return { start, end, text: placed };
}
