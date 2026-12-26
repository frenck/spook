import { isMap, type YAMLMap } from "yaml";

import { placeholders } from "../../configuration/tags.ts";
import { parseYaml } from "../../yaml/parse.ts";
import { column, type Edit } from "../../yaml/spans.ts";
import { yamlText } from "../../yaml/write.ts";
import type { NewBlueprint } from "./blueprint.ts";
import { useOf } from "./proof.ts";
import { secretsAsTags, type Source, writtenValue } from "./source.ts";

// Puts the blueprint in the place of what it was made from, in the text that is
// in the editor. That can be a part of a file, further to the right.
export function useEdit(
  written: string,
  source: Source,
  path: string,
  made: NewBlueprint,
): Edit | undefined {
  const document = parseYaml(written, { customTags: placeholders });
  if (document.errors.length || !isMap(document.contents)) return;
  const root = document.contents as YAMLMap;
  if (!root.range) return;

  const [start, stop] = root.range;
  const end = written.slice(0, stop).trimEnd().length;
  const id: unknown = root.get("id");
  const { use_blueprint: use, ...own } = useOf(source, path, made);

  const { input } = use as { input: Record<string, unknown> };
  const inputs: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(input))
    inputs[name] = writtenValue(value);
  const text = yamlText(
    {
      ...(id !== undefined && { id }),
      ...own,
      use_blueprint: { path, input: inputs },
    },
    { lineWidth: 0, aliasDuplicateObjects: false },
  );
  const indent = " ".repeat(column(written, start));
  const lines = secretsAsTags(text).trimEnd().split("\n");
  const placed = lines
    .map((line, index) => (index && line ? indent + line : line))
    .join("\n");
  return { start, end, text: placed };
}
