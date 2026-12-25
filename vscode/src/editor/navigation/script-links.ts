import { isMap, isScalar, isSeq, type LineCounter, type YAMLMap } from "yaml";

import { actionName, actionSteps } from "../automations/automation-rows.ts";
import { at, positionAt } from "../completion/action-position.ts";
import type { Section } from "../configuration/sections.ts";
import type { scriptIdentities } from "../scripts/identities.ts";
import { lineStart } from "../yaml/lines.ts";

type Identities = ReturnType<typeof scriptIdentities>;

export type ScriptLink = {
  entity?: true;
  id: string;
  definition: boolean;
  start: number;
  end: number;
};

// These actions operate on scripts. Their names are not direct script calls.
const controls = new Set([
  "script.turn_on",
  "script.turn_off",
  "script.toggle",
  "script.reload",
]);

function* scriptSlots(root: YAMLMap) {
  if (root.tag || root.has("use_blueprint")) return;
  for (const step of actionSteps(root)) {
    if (step.tag || (step.has("action") && step.has("service"))) continue;
    const action = step.get(step.has("action") ? "action" : "service", true);
    if (!isScalar(action) || action.tag) continue;
    const name = actionName(step);
    if (!name || !controls.has(name)) {
      yield { kind: "action" as const, value: action, invokes: true };
      continue;
    }
    if (name === "script.reload") continue;
    for (const owner of [
      step,
      step.get("target", true),
      step.get("data", true),
    ]) {
      if (!isMap(owner) || owner.tag) continue;
      const value = owner.get("entity_id", true);
      if ((isSeq(value) || isScalar(value)) && !value.tag)
        yield {
          kind: "entity" as const,
          value,
          invokes: name === "script.turn_on",
        };
    }
  }
}

// Most requests come from typing a space elsewhere in a large YAML file, so
// ask this before anything reads that file.
export function mayNameScript(text: string, cursor: number) {
  const before = text.slice(lineStart(text, cursor), cursor);
  return /^ *(?:- +)*(?:(?:action|service|entity_id):[ \t]+|- +)/.test(before);
}

export function scriptPosition(
  text: string,
  sections: readonly Section[],
  cursor: number,
) {
  if (!mayNameScript(text, cursor)) return;
  const part = sections.find(
    ({ start, end }) => start <= cursor && cursor <= end,
  );
  if (!part) return;
  const span = positionAt(part.text, cursor - part.start, (root, offset) => {
    for (const { kind, value } of scriptSlots(root)) {
      if (!at(value, offset)) continue;
      const existing = isSeq(value)
        ? value.items.flatMap((item) =>
            isScalar(item) && !item.tag && !at(item, offset)
              ? [String(item.value)]
              : [],
          )
        : [];
      return { kind, existing };
    }
  });
  if (!span) return;
  const start = span.start + part.start;
  const prefix = text.slice(start, cursor);
  if (prefix.includes(".") && !prefix.startsWith("script.")) return;
  return { ...span, start, end: span.end + part.start };
}

export function collectScriptLinks(text: string, lines: LineCounter) {
  const links: IndexedLink[] = [];

  function record(
    node: unknown,
    definition = false,
    invokes = false,
    entity = false,
  ) {
    if (
      !isScalar(node) ||
      node.tag ||
      !node.range ||
      typeof node.value !== "string"
    )
      return;
    const id = definition ? "script." + node.value : node.value;
    if (!/^script\.[a-z0-9_]+$/.test(id)) return;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = node.range[0] + quote;
    const end = node.range[1] - quote;
    if (text.slice(start, end) === node.value)
      links.push({
        id,
        definition,
        invokes,
        ...(entity && { entity: true as const }),
        ...(entity && invokes && { launch: true }),
        start,
        end,
        from: lines.linePos(start),
        to: lines.linePos(end),
      });
  }

  function calls(root: YAMLMap) {
    let notifies = false;
    for (const { value, invokes, kind } of scriptSlots(root)) {
      if (
        kind === "action" &&
        typeof value.value === "string" &&
        /^notify\.[a-z0-9_]+$/.test(value.value)
      )
        notifies = true;
      if (isSeq(value))
        for (const item of value.items)
          record(item, false, invokes, kind === "entity");
      else record(value, false, invokes, kind === "entity");
    }
    return notifies;
  }

  return { record, calls, links };
}

export type IndexedLink = ScriptLink & {
  from: Position;
  to: Position;
  invokes: boolean;
  launch?: boolean;
};
type Position = { line: number; col: number };
type Hit = {
  entity?: true;
  path: string;
  start: Position;
  end: Position;
  definition: boolean;
};

export function scriptNavigation() {
  const files = new Map<string, ScriptLink[]>();
  const hits = new Map<string, Hit[]>();
  function record(id: string, hit: Hit) {
    const group = hits.get(id);
    if (group) group.push(hit);
    else hits.set(id, [hit]);
  }
  function add(
    path: string,
    entries: IndexedLink[],
    entities: { id: string; start: number }[],
    lines: LineCounter,
  ) {
    // Script targets appear in both indexes. Include template reads for
    // navigation without turning them into calls in the call hierarchy.
    const links: ScriptLink[] = [...entries];
    const seen = new Set(entries.map((entry) => entry.start));
    for (const { id, definition, from, to, entity } of entries)
      record(id, { path, start: from, end: to, definition, entity });
    for (const { id, start } of entities) {
      if (!id.startsWith("script.") || seen.has(start)) continue;
      const end = start + id.length;
      links.push({ id, start, end, definition: false, entity: true });
      record(id, {
        path,
        entity: true,
        start: lines.linePos(start),
        end: lines.linePos(end),
        definition: false,
      });
    }
    if (links.length) files.set(path, links);
  }
  // With !include_dir_named the filename supplies the key.
  function named(path: string) {
    const match = /(?:^|\/)([a-z0-9_]+)\.yaml$/.exec(path);
    if (!match) return;
    const top = { line: 1, col: 1 };
    record("script." + match[1], {
      path,
      start: top,
      end: top,
      definition: true,
    });
  }
  function at(path: string, offset: number) {
    return files
      .get(path)
      ?.find((item) => item.start <= offset && offset <= item.end);
  }
  function locations(
    path: string,
    offset: number,
    mode: "definition" | "references" | "all",
    identities?: Identities,
  ) {
    const source = at(path, offset);
    if (!source || (mode === "definition" && source.definition)) return [];
    const action =
      source.entity && identities ? identities.action(source.id) : source.id;
    return action ? references(action, mode, identities) : [];
  }
  function references(
    id: string,
    mode: "definition" | "references" | "all" = "references",
    identities?: Identities,
  ): (Omit<Hit, "definition" | "entity"> & { action?: string })[] {
    // A renamed entity can share its spelling with another script's action.
    // Only the entity slots in either bucket follow the registry mapping.
    const renamed = identities?.entity(id);
    const keys = renamed && renamed !== id ? [id, renamed] : [id];
    return keys.flatMap((key) =>
      (hits.get(key) ?? []).flatMap(({ definition, entity, ...location }) => {
        if ((entity && identities ? identities.action(key) : key) !== id)
          return [];
        return mode === "all" || definition === (mode === "definition")
          ? [
              !entity && !definition && renamed && renamed !== id
                ? { ...location, action: id }
                : location,
            ]
          : [];
      }),
    );
  }
  return { add, named, at, locations, references };
}
