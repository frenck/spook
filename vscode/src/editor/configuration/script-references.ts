import { scriptFieldRange } from "../scripts/field-range.ts";
import { scriptFieldUses } from "../scripts/field-uses.ts";
import type { scriptIdentities } from "../scripts/identities.ts";
import { scriptCallSites, scriptFieldAt } from "../scripts/input-sites.ts";
import type { Span } from "../yaml/spans.ts";
import { flowContext } from "./package-scope.ts";
import type { Project } from "./project.ts";
import { scriptBody } from "./script-field.ts";
import { sections } from "./sections.ts";
import { readSources } from "./source-reads.ts";

function owner(data: Project, path: string, offset: number) {
  const parent = data.parents(path)[0];
  const matches = data.symbols.filter(
    (symbol) =>
      symbol.kind === "script" &&
      symbol.id &&
      ((symbol.path === path &&
        symbol.start <= offset &&
        offset < symbol.end) ||
        (parent?.link.tag === "!include" &&
          parent.link.domain === "script" &&
          symbol.path === parent.path &&
          symbol.start <= parent.link.start &&
          parent.link.end <= symbol.end)),
  );
  return matches.length === 1 ? matches[0].id : undefined;
}

type Cursor = {
  data: Project;
  path: string;
  // The file as it is in the editor, which can be further than the project.
  text: string;
  offset: number;
};

export async function scriptFieldReferences(
  { data, path, text, offset }: Cursor,
  includeDeclaration: boolean,
  current: () => boolean,
  scripts?: () => Promise<ReturnType<typeof scriptIdentities> | undefined>,
) {
  if (
    !current() ||
    data.limited ||
    data.parents(path).length > 1 ||
    (!text.includes("fields") && !text.includes("script."))
  )
    return;
  const parts = sections(text, flowContext({ data, path }));
  const part = parts.find((row) => row.start <= offset && offset < row.end);
  if (!part) return;
  const binding =
    part.kind === "script"
      ? scriptFieldUses(part.text, offset - part.start)
      : undefined;
  let identities: ReturnType<typeof scriptIdentities> | undefined;
  let action: string | undefined;
  let name: string | undefined;
  if (binding) {
    action = owner(data, path, part.start + binding.definition.start);
    name = binding.name;
  } else {
    const field = scriptFieldAt(part, offset);
    if (!field) return;
    const { entity } = field.call;
    if (entity) {
      // Without an answer from the home, the entity can be of any script.
      identities = await scripts?.().catch(() => undefined);
      if (!current()) return;
    }
    action = entity ? identities?.action(entity) : field.call.action;
    name = field.name;
  }
  if (!action || !name) return;
  const resolved = await scriptBody(data, path, text, action);
  if (!current() || !resolved) return;
  const { body, target } = resolved;
  const definition = scriptFieldRange(body.text, name);
  if (!definition) return;
  const hits: ReturnType<Project["entityReferences"]> = [];
  function add(file: string, span: Span, base = 0) {
    const start = data.linePos(file, base + span.start);
    const end = data.linePos(file, base + span.end);
    if (start && end) hits.push({ path: file, start, end });
  }
  // From a declaration or template the variable provider already returns
  // the in-script locations. From a caller we need both sides of the link.
  if (!binding) {
    if (includeDeclaration) add(target, definition, body.start);
    const uses = scriptFieldUses(body.text, definition.start);
    for (const ref of uses?.references ?? []) add(target, ref, body.start);
  } else if (
    target !== path ||
    body.start + definition.start !== part.start + binding.definition.start
  )
    return;

  if (!identities && data.hasScriptLaunches()) {
    // Without an answer from the home, only the calls by action are found.
    identities = await scripts?.().catch(() => undefined);
    if (!current()) return;
  }
  const entity = identities?.entity(action);
  const files = new Set(data.scriptCallerPaths(action));
  if (entity && entity !== action)
    for (const file of data.scriptCallerPaths(entity)) files.add(file);
  const wanted = [...files].filter((file) => data.parents(file).length <= 1);
  const read = data.sourceReader(wanted.filter((file) => file !== path));
  const sources = readSources(
    wanted,
    (file) => (file === path ? Promise.resolve(text) : read(file)),
    current,
  );
  for await (const { item: file, text: yaml } of sources) {
    if (yaml === undefined) continue;
    const callers =
      file === path ? parts : sections(yaml, flowContext({ data, path: file }));
    for (const section of callers)
      for (const call of scriptCallSites(section)) {
        if (call.entity ? call.entity !== entity : call.action !== action)
          continue;
        for (const field of call.fields)
          if (field.id === name) add(file, field);
      }
  }
  return current() ? hits : undefined;
}
