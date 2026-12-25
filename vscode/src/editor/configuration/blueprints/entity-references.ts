import { inputEntities } from "../../blueprints/entity-inputs.ts";
import type { ParsedFile } from "../project.ts";
import type { inputFiles } from "./input-files.ts";
import type { BlueprintInstance } from "./inputs.ts";
import { type BlueprintReader, resolveBlueprint } from "./usage.ts";

// A cached YAML file can acquire a different owner or selector without
// changing its own text. Keep resolved IDs specific to this project snapshot.
export async function blueprintEntities(
  reader: BlueprintReader,
  path: string,
  file: ParsedFile,
  included: ReturnType<typeof inputFiles>["files"],
  read: () => Promise<string | undefined>,
) {
  const values = included.get(path);
  const items = file.blueprints?.items.filter((item) => item.inputs.size) ?? [];
  if (!values && !items.length) return;
  const selectors = new Map<number, unknown>();
  async function collect(
    item: BlueprintInstance,
    keys: BlueprintInstance["inputs"],
  ) {
    const model = (await resolveBlueprint({ data: reader, path }, item))?.model;
    if (!model || model.problems.some((p) => p.kind === "duplicate")) return;
    for (const [name, key] of keys) {
      const field = model.inputs.get(name);
      if (
        field?.selectorConfig &&
        (field.selector === "entity" || field.selector === "target")
      )
        selectors.set(key.start, field.selectorConfig);
    }
  }
  if (values?.keys) await collect(values.owner, values.keys);
  for (const item of items) await collect(item, item.inputs);
  const text = selectors.size ? await read() : undefined;
  const inputs =
    text?.length === file.length ? inputEntities(text, selectors) : [];
  // Both YAML visitors follow source order. Advance past each inline input
  // once, even when thousands of ordinary references follow the last one.
  let index = 0;
  const entities = file.entities.filter((ref) => {
    if (ref.template) return true;
    if (values) return false;
    while (index < items.length) {
      const { inputStart, inputEnd } = items[index];
      if (
        inputStart !== undefined &&
        inputEnd !== undefined &&
        ref.start < inputEnd
      )
        return ref.start < inputStart;
      index++;
    }
    return true;
  });
  return {
    entities: [...entities, ...inputs].sort((a, b) => a.start - b.start),
    inputs,
  };
}
