import { scriptDraftFields } from "../scripts/draft-fields.ts";
import { directScript } from "../scripts/identities.ts";
import { scriptFieldRange } from "../scripts/field-range.ts";
import { scriptCallSites } from "../scripts/input-sites.ts";
import { flowContext } from "./package-scope.ts";
import type { Project } from "./project.ts";
import { sectionMapping, sections } from "./sections.ts";

export function localScriptNames(data: Project) {
  const seen = new Set<string>();
  const unique = new Set<string>();
  for (const { kind, id, path } of data.symbols) {
    if (kind !== "script" || !id || !directScript(id)) continue;
    if (seen.has(id)) unique.delete(id);
    else if (data.parents(path).length <= 1) unique.add(id);
    seen.add(id);
  }
  return [...unique].sort();
}

// Resolve on demand. The project keeps symbol ranges, never script bodies.
async function scriptBody(
  data: Project,
  path: string,
  text: string,
  action: string,
) {
  if (!directScript(action) || data.limited || data.parents(path).length > 1)
    return;
  const matches = data.symbols.filter(
    (symbol) => symbol.kind === "script" && symbol.id === action,
  );
  if (matches.length !== 1) return;
  const symbol = matches[0];
  if (data.parents(symbol.path).length > 1) return;

  // A script dictionary may delegate this one script to its own file.
  const include = data.links
    .get(symbol.path)
    ?.find(
      (link) =>
        symbol.start <= link.start &&
        link.end <= symbol.end &&
        link.domain === "script",
    );
  if (
    include &&
    (include.problem ||
      include.tag !== "!include" ||
      include.targets.length !== 1)
  )
    return;
  const target = include ? include.targets[0] : symbol.path;
  if (data.parents(target).length > 1) return;
  const yaml =
    target === path
      ? text
      : await data.readSource(target).catch(() => undefined);
  if (yaml === undefined) return;
  const bodies = include
    ? [{ text: yaml, start: 0 }]
    : sections(yaml, flowContext({ data, path: target })).filter((section) => {
        const row = sectionMapping(section);
        if (section.kind !== "script" || !row?.range) return false;
        return symbol.start <= row.range[0] && row.range[0] < symbol.end;
      });
  if (bodies.length !== 1) return;
  return { target, body: bodies[0] };
}

export async function localScriptFields(
  data: Project,
  path: string,
  text: string,
  action: string,
): Promise<Record<string, unknown> | undefined> {
  const resolved = await scriptBody(data, path, text, action);
  return resolved && scriptDraftFields(resolved.body.text);
}

export async function scriptFieldDefinition(
  data: Project,
  path: string,
  text: string,
  offset: number,
) {
  if (
    data.limited ||
    !text.includes("script.") ||
    data.parents(path).length > 1
  )
    return;
  const source = sections(text, flowContext({ data, path })).find(
    (section) => section.start <= offset && offset < section.end,
  );
  if (!source) return;
  for (const call of scriptCallSites(source)) {
    // A turn_on target is an entity ID and may have been renamed independently.
    if (call.entity) continue;
    const field = call.fields.find(
      ({ start, end }) => start <= offset && offset <= end,
    );
    if (!field) continue;
    const resolved = await scriptBody(data, path, text, call.action);
    if (!resolved) return;
    const { target, body } = resolved;
    const span = scriptFieldRange(body.text, field.id);
    if (!span) return;
    const start = data.linePos(target, body.start + span.start);
    const end = data.linePos(target, body.start + span.end);
    if (start && end) return { path: target, start, end };
  }
}
