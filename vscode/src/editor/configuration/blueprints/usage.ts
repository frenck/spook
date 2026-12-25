import { t } from "../../../i18n.ts";
import { lineAround, pathPosition } from "../../blueprints/paths.ts";
import {
  localValueIssues,
  includedValueIssues,
} from "../../blueprints/values.ts";
import type { BlueprintInput as Field } from "../../blueprints/catalog.ts";
import { blueprintDomain } from "../paths.ts";
import type { Project } from "../project.ts";
import {
  blueprint,
  instances,
  instanceProblems,
  includedInputs,
  type Blueprint,
  type BlueprintInstance,
  type BlueprintInput,
  type BlueprintProblem,
} from "./inputs.ts";

export type BlueprintReader = {
  domain(path: string): string | undefined;
  readBlueprint(path: string): Promise<string | undefined>;
};
type DefinitionSource = { data: BlueprintReader; path: string };
type Source = { data: Project; path: string };
type Definition = { path: string; model?: Blueprint; problem?: string };

// Edits to any contributing buffer produce a new project. Share one read
// across all instances of the same blueprint for that project revision.
const definitions = new WeakMap<
  BlueprintReader["readBlueprint"],
  Map<string, Promise<Definition>>
>();

export function definitionPath(
  source: DefinitionSource,
  item: Pick<BlueprintInstance, "domain" | "path">,
) {
  const domain = item.domain ?? source.data.domain(source.path);
  if (domain) return "blueprints/" + domain + "/" + item.path;
}

export function instanceReferences(
  data: Project,
  definition: string,
  name?: string,
) {
  const hits = [];
  for (const path of data.links.keys()) {
    const index = data.instanceIndex(path);
    if (!index) continue;
    for (const item of index.items) {
      if (definitionPath({ data, path }, item) !== definition) continue;
      const span = name ? item.inputs.get(name) : item;
      if (span)
        hits.push({
          path,
          start: index.lines.linePos(span.start),
          end: index.lines.linePos(span.end),
        });
    }
  }
  if (name)
    for (const [path, file] of data.blueprintInputs.files) {
      if (definitionPath({ data, path }, file.owner) !== definition) continue;
      const span = file.keys?.get(name);
      if (!span) continue;
      const start = data.linePos(path, span.start);
      const end = data.linePos(path, span.end);
      if (start && end) hits.push({ path, start, end });
    }
  return hits;
}

export function resolveBlueprint(
  source: DefinitionSource,
  item: BlueprintInstance,
) {
  const path = definitionPath(source, item);
  const domain = path && blueprintDomain(path);
  if (!path || !domain) return;
  let cache = definitions.get(source.data.readBlueprint);
  if (!cache) {
    cache = new Map();
    definitions.set(source.data.readBlueprint, cache);
  }
  const found = cache.get(path);
  if (found) return found;
  if (cache.size >= 128) return;
  const task = load(source.data, path, domain);
  cache.set(path, task);
  return task;
}

async function load(
  data: BlueprintReader,
  path: string,
  domain: string,
): Promise<Definition> {
  try {
    const text = await data.readBlueprint(path);
    if (text === undefined)
      return { path, problem: t("Blueprint not found in this configuration.") };
    const model = blueprint(text);
    if (!model)
      return { path, problem: t("Could not read the blueprint definition.") };
    if (model.domain !== domain)
      return {
        path,
        problem: t("The blueprint domain does not match this configuration."),
      };
    return { path, model };
  } catch {
    return { path, problem: t("Could not read the blueprint file.") };
  }
}

export function selectorField(id: string, input: BlueprintInput): Field {
  return {
    id,
    name: input.name,
    section: input.section,
    required: input.required,
    selector: input.selectorConfig,
  };
}

export async function blueprintProblems(
  source: Source,
  text: string,
  // The instances in this text, when somebody found them already.
  known?: BlueprintInstance[],
): Promise<BlueprintProblem[]> {
  const domain = blueprintDomain(source.path);
  if (domain) {
    const definition = blueprint(text);
    if (!definition) return [];
    const result = definition.problems;
    if (definition.domain !== domain)
      result.push({
        start: 0,
        end: 1,
        message: t("The blueprint domain does not match its directory."),
      });
    return result;
  }
  const file = source.data.blueprintInputs.files.get(source.path);
  if (file) {
    const inputs = file.keys ?? includedInputs(text);
    if (!inputs) return [];
    const target = await resolveBlueprint(source, file.owner);
    const model = target?.model;
    if (!model || model.problems.some((p) => p.kind === "duplicate")) return [];
    const fields = [...model.inputs].map(([id, input]) =>
      selectorField(id, input),
    );
    return [
      ...instanceProblems({ ...file.owner, inputs }, model),
      ...includedValueIssues(text, fields),
    ];
  }
  if (!text.includes("use_blueprint")) return [];
  const problems: BlueprintProblem[] = [];
  const definitions = new Map<number, Field[]>();
  const area = source.data.area(source.path) ?? "fragment";
  for (const item of known ?? instances(text, undefined, area)) {
    const target = await resolveBlueprint(source, item);
    if (!target) continue;
    if (target.problem)
      problems.push({
        start: item.start,
        end: item.end,
        message: target.problem,
      });
    if (!target.model) continue;
    if (item.inputInclude !== undefined) {
      const link = source.data.links
        .get(source.path)
        ?.find((l) => l.start === item.inputInclude);
      const inputs = link && source.data.blueprintInputs.uses.get(link)?.keys;
      if (inputs)
        problems.push(
          ...instanceProblems(
            { ...item, inputInclude: undefined, inputs },
            target.model,
          ).filter((p) => p.kind === "missing"),
        );
      continue;
    }
    problems.push(...instanceProblems(item, target.model));
    if (target.model.problems.some((problem) => problem.kind === "duplicate"))
      continue;
    const fields: Field[] = [];
    for (const id of item.inputs.keys()) {
      const input = target.model.inputs.get(id);
      if (input) fields.push(selectorField(id, input));
    }
    if (fields.length) definitions.set(item.bodyStart, fields);
  }
  return [...problems, ...localValueIssues(text, definitions)];
}

// Parse a temporary valid key or path. The probe must land at the cursor
// inside use_blueprint, including when nested in a list or script mapping.
export function instancePosition(text: string, offset: number, area?: string) {
  const cursor = lineAround(text, offset);
  const { start: line, prefix, suffix } = cursor;
  const path = pathPosition(cursor);
  if (path) {
    const probe =
      text.slice(0, path.start) + "candidate.yaml" + text.slice(path.end);
    const item = instances(probe, undefined, area).find(
      (i) => i.start === path.start && i.path === "candidate.yaml",
    );
    if (item) return { ...path, item };
    return;
  }
  if (!/^ *(?:#.*)?$/.test(suffix)) return;
  const key = /^( +)[\w-]*$/.exec(prefix);
  if (!key) return;
  const start = line + key[1].length;
  const probe =
    text.slice(0, start) + "spook_candidate: null" + text.slice(offset);
  const item = instances(probe, undefined, area).find(
    (i) => i.inputs.get("spook_candidate")?.start === start,
  );
  if (item) {
    item.inputs.delete("spook_candidate");
    return { kind: "input" as const, item, start };
  }
}

// Home Assistant resolves unquoted mapping keys such as on and 01 to
// booleans and integers. Keep distinct input names distinct.
export function inputKey(name: string) {
  return /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(name) &&
    !/^(?:yes|no|true|false|on|off|null)$/i.test(name)
    ? name
    : JSON.stringify(name);
}

// Insert after the header, before existing values. Check the resulting YAML
// still binds every key to the same instance before offering a quick fix.
export function requiredInputs(
  text: string,
  item: BlueprintInstance,
  model: Blueprint,
  area?: string,
) {
  const missing = [...model.inputs].filter(
    ([key, input]) => input.required && !item.inputs.has(key),
  );
  if (
    !missing.length ||
    model.problems.some((issue) => issue.kind === "duplicate")
  )
    return;
  const header = item.inputKey ?? item.start;
  const start = text.lastIndexOf("\n", header - 1) + 1;
  const newline = text.indexOf("\n", header);
  const line = text
    .slice(start, newline < 0 ? undefined : newline)
    .replace(/\r$/, "");
  const indent = /^ */.exec(line)![0];
  const create = item.inputKey === undefined;
  if (create ? !/^ +path: +/.test(line) : !/^ +input: *(?:#.*)?$/.test(line))
    return;
  const first = item.inputs.values().next().value;
  const padding = first
    ? text.slice(text.lastIndexOf("\n", first.start - 1) + 1, first.start)
    : indent + "  ";
  if (!/^ +$/.test(padding) || padding.length <= indent.length) return;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const prefix = create ? eol + indent + "input:" : "";
  const fields = missing.map(([key]) => eol + padding + inputKey(key) + ": ");
  const offset = start + line.length;
  const probe =
    text.slice(0, offset) + prefix + fields.join("") + text.slice(offset);
  const updated = instances(probe, undefined, area).find(
    (row) => row.bodyStart === item.bodyStart && row.path === item.path,
  );
  if (
    !updated ||
    updated.inputs.size !== item.inputs.size + missing.length ||
    missing.some(([key]) => !updated.inputs.has(key))
  )
    return;
  return { offset, prefix, fields, names: missing.map(([key]) => key) };
}
