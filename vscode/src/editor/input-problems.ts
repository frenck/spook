import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import { platformRows } from "./platform-position.ts";
import type { Scope } from "./platform-data.ts";
import { actionName, actionSteps } from "./action-position.ts";
import { inputProblem, type InputField } from "./input-schema.ts";

type Problem = { start: number; end: number; message: string };
type Literal = {
  field: string;
  index?: number;
  value: number;
  start: number;
  end: number;
};

// Bound background requests even when a large draft contains many actions.
const maxPerScope = 16;
const batchSize = 4;

type Source = Scope | "action";
type Group = { scope: Source; name: string; inputs: Literal[] };

function numericInputs(text: string) {
  const groups = new Map<string, Group>();
  const counts = { action: 0, trigger: 0, condition: 0 };
  const doc = parseDocument(text, { stringKeys: true, prettyErrors: false });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents))
    return groups;
  if (doc.contents.has("use_blueprint")) return groups;

  function collect(scope: Source, name: string, data: unknown) {
    if (!isMap(data)) return;
    const id = scope + ":" + name;
    let group = groups.get(id);
    if (!group && counts[scope] >= maxPerScope) return;
    for (const { key, value } of data.items) {
      if (!isScalar(key) || typeof key.value !== "string") continue;
      const items = isSeq(value) ? value.items : [value];
      for (const [index, item] of items.entries()) {
        if (
          !isScalar(item) ||
          typeof item.value !== "number" ||
          !Number.isFinite(item.value) ||
          !item.range
        )
          continue;
        const [start, end] = item.range;
        if (!group) {
          group = { scope, name, inputs: [] };
          groups.set(id, group);
          counts[scope]++;
        }
        group.inputs.push({
          field: key.value,
          index: isSeq(value) ? index : undefined,
          value: item.value,
          start,
          end,
        });
      }
    }
  }
  for (const step of actionSteps(doc.contents)) {
    const name = actionName(step);
    if (name) collect("action", name, step.get("data", true));
  }
  for (const { scope, platform, row } of platformRows(doc.contents)) {
    collect(
      scope,
      platform,
      platform.includes(".") ? row.get("options", true) : row,
    );
  }
  return groups;
}

export async function inputProblems(
  text: string,
  schema: (name: string, scope: Source) => Promise<Map<string, InputField>>,
  cancelled: () => boolean,
): Promise<Problem[]> {
  if (cancelled()) return [];
  const groups = [...numericInputs(text).values()];
  const problems: Problem[] = [];
  for (let i = 0; i < groups.length; i += batchSize) {
    const batch = groups.slice(i, i + batchSize);
    const schemas = await Promise.all(
      batch.map(({ name, scope }) =>
        schema(name, scope).catch(() => undefined),
      ),
    );
    if (cancelled()) return [];
    for (const [index, { name, inputs }] of batch.entries()) {
      for (const { field, index: position, value, start, end } of inputs) {
        const definition = schemas[index]?.get(field);
        const input =
          position === undefined
            ? definition
            : definition?.prefixItems?.[position];
        if (!input) continue;
        const message = inputProblem(input, value);
        if (message)
          problems.push({
            start,
            end,
            message: `${name} · ${field} — ${message}`,
          });
      }
    }
  }
  return problems.sort((a, b) => a.start - b.start);
}
