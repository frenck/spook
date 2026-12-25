import { scriptDraftFields } from "../scripts/draft-fields.ts";
import { directScript, type scriptIdentities } from "../scripts/identities.ts";
import { scriptFieldRange } from "../scripts/field-range.ts";
import { scriptCallSites } from "../scripts/input-sites.ts";
import { flowContext } from "./package-scope.ts";
import type { Project } from "./project.ts";
import { sectionMapping, sections, type Section } from "./sections.ts";

// The files with scripts, read and split once for everything that is asked of
// them. Only keep this while one question is answered.
function scriptFiles(data: Project, path: string, text: string) {
  const texts = new Map<string, Promise<string | undefined>>();
  const scripts = new Map<string, Section[]>();

  return {
    read(target: string) {
      let reading = texts.get(target);
      if (!reading) {
        reading =
          target === path
            ? Promise.resolve(text)
            : data.readSource(target).catch(() => undefined);
        texts.set(target, reading);
      }
      return reading;
    },
    scripts(target: string, yaml: string) {
      let found = scripts.get(target);
      if (!found) {
        found = sections(yaml, flowContext({ data, path: target })).filter(
          ({ kind }) => kind === "script",
        );
        scripts.set(target, found);
      }
      return found;
    },
  };
}

// Resolve on demand. The project keeps symbol ranges, never script bodies.
export async function scriptBody(
  data: Project,
  path: string,
  text: string,
  action: string,
  files = scriptFiles(data, path, text),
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
  const yaml = await files.read(target);
  if (yaml === undefined) return;
  const bodies = include
    ? [{ text: yaml, start: 0 }]
    : files.scripts(target, yaml).filter((section) => {
        const row = sectionMapping(section);
        if (!row?.range) return false;
        return symbol.start <= row.range[0] && row.range[0] < symbol.end;
      });
  if (bodies.length !== 1) return;
  return { target, body: bodies[0] };
}

export function localScriptFields(data: Project, path: string, text: string) {
  const files = scriptFiles(data, path, text);
  return async (
    action: string,
  ): Promise<Record<string, unknown> | undefined> => {
    const resolved = await scriptBody(data, path, text, action, files);
    return resolved && scriptDraftFields(resolved.body.text);
  };
}

export async function scriptFieldDefinition(
  data: Project,
  path: string,
  text: string,
  offset: number,
  scripts?: () => Promise<ReturnType<typeof scriptIdentities> | undefined>,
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
    const field = call.fields.find(
      ({ start, end }) => start <= offset && offset <= end,
    );
    if (!field) continue;
    // A launch uses the entity ID, which can differ from the script key.
    const action = call.entity
      ? (await scripts?.().catch(() => undefined))?.action(call.entity)
      : call.action;
    if (!action) return;
    const resolved = await scriptBody(data, path, text, action);
    if (!resolved) return;
    const { target, body } = resolved;
    const span = scriptFieldRange(body.text, field.id);
    if (!span) return;
    const start = data.linePos(target, body.start + span.start);
    const end = data.linePos(target, body.start + span.end);
    if (start && end) return { path: target, start, end };
  }
}
