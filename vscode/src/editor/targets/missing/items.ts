import {
  inProtectedYaml,
  type ConfigurationDocument,
} from "../../configuration/sections.ts";
import {
  targetIssues,
  type EntityRenames,
  type Inventory,
} from "../target-health.ts";
import type { TargetReference } from "../target-references.ts";
import type { TargetKind } from "../target-registry.ts";

export type MissingItem = {
  kind: TargetKind;
  id: string;
  refs: TargetReference[];
  // Entity IDs that a template spells out.
  templates: TargetReference[];
  renamedTo?: string;
};

export type References = {
  refs: TargetReference[];
  templates?: TargetReference[];
};

export function itemKey({ kind, id }: Pick<MissingItem, "kind" | "id">) {
  return kind + ":" + id;
}

// What somebody chooses for a device or a place helps to find the entities
// that belong to it, so entities are asked last.
const order: TargetKind[] = ["device", "area", "floor", "label", "entity"];

// A change inside an anchor reaches every alias of it, so that stays as it is.
export function independent(
  doc: ConfigurationDocument,
  { refs, templates = [] }: References,
) {
  const alone = ({ start, end }: TargetReference) =>
    !inProtectedYaml(doc, start, end);
  return { refs: refs.filter(alone), templates: templates.filter(alone) };
}

// Every different thing in the document that this home does not have. The
// same entity on four lines is one of them. A disabled one is still there.
export function missingItems(
  { refs, templates = [] }: References,
  inventory: Inventory,
  renames: Pick<EntityRenames, "lookup">,
): MissingItem[] {
  const items = new Map<string, MissingItem>();

  function collect(list: TargetReference[], place: "refs" | "templates") {
    for (const issue of targetIssues(list, inventory, renames)) {
      if (issue.status !== "missing") continue;
      const { kind, id } = issue.ref;
      const key = itemKey(issue.ref);
      const item = items.get(key) ?? {
        kind,
        id,
        refs: [],
        templates: [],
        renamedTo: issue.renamedTo,
      };
      item[place].push(issue.ref);
      items.set(key, item);
    }
  }
  collect(refs, "refs");
  collect(templates, "templates");

  const first = ({ refs, templates }: MissingItem) =>
    Math.min(...[...refs.slice(0, 1), ...templates.slice(0, 1)].map(start));
  return [...items.values()].sort(
    (a, b) =>
      order.indexOf(a.kind) - order.indexOf(b.kind) || first(a) - first(b),
  );
}

function start(ref: TargetReference) {
  return ref.start;
}
