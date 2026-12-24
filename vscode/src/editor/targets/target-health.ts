import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { HomeData } from "../home/home-data.ts";
import type { TargetReference } from "./target-references.ts";
import type { Target, TargetKind } from "./target-registry.ts";

export type Inventory = NonNullable<Awaited<ReturnType<HomeData["inventory"]>>>;
export type TargetIssue = {
  ref: TargetReference;
  status: "missing" | "disabled" | "unavailable" | "inactive" | "unknown";
  message: string;
  renamedTo?: string;
};

// Entity states describe the device's members, not its connectivity.
export function deviceAdvisory({ registry, states }: Inventory, id: string) {
  if (!registry.complete || registry.lookup("device", id)?.disabled) return;
  let enabled = 0;
  for (const member of registry.members?.("device", id) ?? []) {
    const entity = registry.lookup("entity", member);
    if (!entity) return;
    if (entity.disabled) continue;
    if (states.get(member)?.state !== "unavailable") return;
    enabled++;
  }
  if (enabled) return t("All enabled entities on this device are unavailable.");
}

export function targetIssues(
  refs: TargetReference[],
  inventory: Inventory,
  observed?: Pick<EntityRenames, "lookup">,
): TargetIssue[] {
  const { registry, states } = inventory;
  const issues: TargetIssue[] = [];
  for (const ref of refs) {
    const { kind, id } = ref;
    const target = registry.lookup(kind, id);
    const state = kind === "entity" ? states.get(id) : undefined;
    if (!target && !state) {
      if (ref.created) continue;
      const renamed =
        kind === "entity" &&
        (registry.renamedEntity?.(id) ?? observed?.lookup(ref));
      const destination = renamed && registry.lookup("entity", renamed);
      if (destination) {
        issues.push({
          ref,
          status: "missing",
          renamedTo: destination.id,
          message:
            t(
              "“{0}” was renamed to “{1}” in Home Assistant.",
              id,
              destination.id,
            ) +
            (destination.disabled ? t(" The new entity ID is disabled.") : ""),
        });
        continue;
      }
      issues.push({
        ref,
        status: "missing",
        message: t(
          "Home Assistant could not find {0} “{1}” on this home.",
          kind,
          id,
        ),
      });
    } else if (target?.disabled)
      issues.push({
        ref,
        status: "disabled",
        message: t("“{0}” is disabled in Home Assistant.", id),
      });
    else if (kind === "device") {
      const message = deviceAdvisory(inventory, id);
      if (message) issues.push({ ref, status: "unavailable", message });
    } else if (kind === "entity" && !state)
      issues.push({
        ref,
        status: "inactive",
        message: t("“{0}” is registered but has no current state.", id),
      });
    else if (state?.state === "unavailable" || state?.state === "unknown")
      issues.push({
        ref,
        status: state.state,
        message: t("The current state of “{0}” is {1}.", id, state.state),
      });
  }
  return issues;
}

export function needsRepair(issue: TargetIssue) {
  return issue.status === "disabled" || issue.status === "missing";
}

export function availableReplacement(
  { registry, states }: Inventory,
  kind: TargetKind,
  id: string,
) {
  const target = registry.lookup(kind, id);
  return target ? !target.disabled : kind === "entity" && states.has(id);
}

export function replacements(
  { registry, states }: Inventory,
  kind: TargetKind,
): Target[] {
  // repairOptions ranks these by similarity, so skip the registry name sort.
  const targets: Target[] = [];
  for (const target of registry.targets(kind))
    if (!target.disabled) targets.push(target);
  if (kind === "entity")
    for (const { id, name } of states.values())
      if (!registry.lookup(kind, id))
        targets.push({ id, name, search: [id, name].join(" ") });
  return targets;
}

// A rename is evidence only within one continuous connection. Reuse of
// either ID breaks the chain, even if the spelling still looks similar.
export class EntityRenames {
  private readonly names = new Map<string, string>();
  lookup(ref: TargetReference) {
    return ref.kind === "entity" ? this.names.get(ref.id) : undefined;
  }
  observe(event: unknown) {
    if (!mapping(event) || !mapping(event.data)) return;
    const { action, entity_id: id, old_entity_id: old } = event.data;
    if (typeof id !== "string") return;
    if (action === "update" && typeof old === "string" && old !== id) {
      this.names.delete(id);
      for (const [from, to] of this.names) {
        if (to === old) this.names.set(from, id);
      }
      this.names.set(old, id);
    } else if (action === "remove" || action === "create") {
      this.names.delete(id);
      for (const [from, to] of this.names)
        if (to === id) this.names.delete(from);
    }
  }
}
