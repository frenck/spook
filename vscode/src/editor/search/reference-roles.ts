import { isMap, parseDocument, type YAMLMap } from "yaml";

import { automationSlots } from "../automations/automation-rows.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { targetsInMap } from "../targets/target-references.ts";

type Role = "Trigger" | "Condition" | "Action";

const roles: Partial<Record<string, { label: Role; priority: number }>> = {
  trigger: { label: "Trigger", priority: 2 },
  condition: { label: "Condition", priority: 3 },
  step: { label: "Action", priority: 1 },
  branch: { label: "Action", priority: 1 },
  repeat: { label: "Action", priority: 1 },
};

function slotRoles(root: YAMLMap, kind: DocumentKind) {
  const result: { start: number; end: number; role: Role; priority: number }[] =
    [];
  for (const [section, row] of automationSlots(root, kind)) {
    const role = roles[section];
    const range = row.range;
    if (!role || !range) continue;
    result.push({
      start: range[0],
      end: range[2] ?? range[1],
      role: role.label,
      priority: role.priority,
    });
  }
  return result;
}

export function referenceRoles(
  text: string,
  kind: DocumentKind,
  id?: string,
): Map<number, string> {
  const doc = parseDocument(text, { stringKeys: true, logLevel: "error" });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents))
    return new Map();
  return rolesInMap(text, kind, doc.contents, id);
}

export function rolesInMap(
  text: string,
  kind: DocumentKind,
  root: YAMLMap,
  id?: string,
) {
  const result = new Map<number, string>();
  const refs = targetsInMap(text, kind, root).filter(
    (ref) => ref.kind === "entity" && (!id || ref.id === id),
  );
  if (!refs.length) return result;
  if (kind === "dashboard") {
    for (const ref of refs) result.set(ref.start, "Display");
    return result;
  }

  // Targets are ordered by offset. Only consider slots enclosing each
  // target, even when indexing all the targets in a long sequence.
  const slots = slotRoles(root, kind).sort((a, b) => a.start - b.start);
  let active: typeof slots = [];
  let next = 0;
  for (const ref of refs) {
    while (next < slots.length && slots[next].start <= ref.start)
      active.push(slots[next++]);
    active = active.filter((slot) => slot.end > ref.start);
    let best: { span: number; role: string; priority: number } | undefined;
    for (const slot of active) {
      const span = slot.end - slot.start;
      if (
        !best ||
        span < best.span ||
        (span === best.span && slot.priority > best.priority)
      )
        best = { span, role: slot.role, priority: slot.priority };
    }
    if (best) result.set(ref.start, best.role);
  }
  return result;
}
