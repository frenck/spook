import { scriptFieldRange } from "../scripts/field-range.ts";
import { scriptCallSites } from "../scripts/input-sites.ts";
import { flowContext } from "./package-scope.ts";
import type { Project } from "./project.ts";
import { sectionMapping, sections } from "./sections.ts";

// Resolve on demand. The project keeps symbol ranges, never script bodies.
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
    const matches = data.symbols.filter(
      (symbol) => symbol.kind === "script" && symbol.id === call.action,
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
      : sections(yaml, flowContext({ data, path: target })).filter(
          (section) => {
            const row = sectionMapping(section);
            if (section.kind !== "script" || !row?.range) return false;
            return symbol.start <= row.range[0] && row.range[0] < symbol.end;
          },
        );
    if (bodies.length !== 1) return;
    const body = bodies[0];
    const span = scriptFieldRange(body.text, field.id);
    if (!span) return;
    const start = data.linePos(target, body.start + span.start);
    const end = data.linePos(target, body.start + span.end);
    if (start && end) return { path: target, start, end };
  }
}
