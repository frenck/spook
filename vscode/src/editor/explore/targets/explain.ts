import { QuickPickItemKind, window, type QuickPickItem } from "vscode";
import type { Remote } from "../../../connection/session.ts";
import type { HomeData } from "../../home/home-data.ts";
import { display } from "../inspection/attributes.ts";
import {
  compareTargetsAt,
  explanation,
  targetPreview,
  targetChange,
  type Source,
} from "./target-explanation.ts";

type Item = QuickPickItem & {
  entityId?: string;
  location?: { start: number; end: number };
};

function group(label: string, items: Item[]): Item[] {
  return items.length
    ? [{ kind: QuickPickItemKind.Separator, label }, ...items]
    : [];
}

function request(remote: Remote, target: unknown, current: () => boolean) {
  return remote.client.request("explain_target", { target }).catch((error) => {
    if (!current()) return;
    if (error?.code === "unknown_command")
      throw new Error("This version of Home Assistant cannot explain targets.");
    throw error;
  });
}

export async function explainTarget(
  remote: Remote,
  text: string,
  offset: number,
  current: () => boolean,
  data?: HomeData,
  reveal?: (start: number, end: number) => void,
  lineOffset = 0,
): Promise<string | undefined> {
  if (!current()) return;
  const preview = targetPreview(text, offset);
  if (!preview)
    throw new Error(
      "Place the cursor on a target or its action. Aliases and ambiguous selections cannot be explained.",
    );
  const { target, unresolved } = preview;
  const lines = [0];
  if (unresolved.length)
    for (const match of text.matchAll(/\n/g)) lines.push(match.index + 1);
  let line = 0;
  const pending: Item[] = unresolved.map((location) => {
    while (lines[line + 1] <= location.start) line++;
    const field = location.field.replace("_id", "");
    return {
      label: (location.exclude ? "Exclude " : "Include ") + field,
      description: "Template · Line " + (lineOffset + line + 1),
      location,
    };
  });
  const [raw, inventory] = await Promise.all([
    target && request(remote, target, current),
    target && data?.inventory().catch(() => undefined),
  ]);
  if (!current()) return;
  const { entities, empty, ineffective } = target
    ? explanation(raw)
    : { entities: [], empty: [], ineffective: [] };
  function name({ type, id }: Source) {
    const target = inventory?.registry.lookup(type, id);
    if (
      inventory &&
      !target &&
      !(type === "entity" && inventory.states.has(id))
    )
      return type + " " + id + " (missing)";
    return (
      type + " " + (target?.name ? display(target.name) + " (" + id + ")" : id)
    );
  }
  const included: Item[] = [];
  const excluded: Item[] = [];
  const missing: Item[] = [];
  for (const [id, reasons] of entities) {
    const entity = inventory?.states.get(id);
    const target = inventory?.registry.lookup("entity", id);
    const absent = inventory && !entity && !target;
    const removed = reasons.excludes.length > 0;
    const detail = ["Included by " + reasons.includes.map(name).join(", ")];
    if (removed)
      detail.push("Removed by " + reasons.excludes.map(name).join(", "));
    const title = entity?.name ?? target?.name ?? id;
    const destination = absent ? missing : removed ? excluded : included;
    destination.push({
      label: display(title),
      description: [title !== id && id, target?.disabled && "Disabled"]
        .filter(Boolean)
        .join(" · "),
      detail: display(detail.join(" · "), 360),
      entityId: absent ? undefined : id,
    });
  }
  const unmatched = [
    ...empty.map((item) => ({
      label: name(item),
      description: "No visible entities",
    })),
    ...ineffective.map((item) => ({
      label: name(item),
      description: "Exclusion removed nothing visible",
    })),
  ];
  const result = await window.showQuickPick(
    [
      ...group("Unresolved", pending),
      ...group(pending.length ? "Possible matches" : "Included", included),
      ...group("Excluded", excluded),
      ...group("Missing", missing),
      ...group("No effect", unmatched),
    ],
    {
      title: pending.length
        ? `Partial target on ${remote.name} · ${pending.length} unresolved`
        : `Target on ${remote.name} · ${included.length} included · ${excluded.length} excluded`,
      placeHolder: pending.length
        ? "Templates can add or remove matches. Select a template to find it in YAML."
        : "Before action-specific filtering. Select an entity to inspect it.",
      matchOnDetail: true,
      matchOnDescription: true,
    },
  );
  if (!current()) return;
  if (result?.location) reveal?.(result.location.start, result.location.end);
  return result?.entityId;
}

const refusals = {
  current:
    "Place the cursor on a static target or its action. Templates, aliases and ambiguous selections cannot be compared.",
  saved:
    "The saved version of this step has a target that cannot be explained, like a template.",
  moved:
    "This step cannot be matched to the saved version. Steps with the same action were added, removed or moved.",
};

// Compare what the target reaches in the saved version and in the draft.
export async function compareTarget(
  remote: Remote,
  saved: string,
  text: string,
  offset: number,
  current: () => boolean,
  data?: HomeData,
): Promise<string | undefined> {
  if (!current()) return;
  const comparison = compareTargetsAt(saved, text, offset);
  if ("reason" in comparison) throw new Error(refusals[comparison.reason]);

  const { before, after } = comparison;
  const [previous, next, inventory] = await Promise.all([
    before && request(remote, before, current),
    request(remote, after, current),
    data?.inventory().catch(() => undefined),
  ]);
  if (!current()) return;

  const { added, removed, kept } = targetChange(
    before && explanation(previous),
    explanation(next),
  );
  if (!added.length && !removed.length) {
    void window.showInformationMessage(
      `The target reaches the same ${kept} ${kept === 1 ? "entity" : "entities"} as the saved version.`,
    );
    return;
  }

  function item(id: string): Item {
    const entity = inventory?.states.get(id);
    const target = inventory?.registry.lookup("entity", id);
    const absent = inventory && !entity && !target;
    const title = entity?.name ?? target?.name ?? id;
    return {
      label: display(title),
      description: [
        title !== id && id,
        absent && "Missing",
        target?.disabled && "Disabled",
      ]
        .filter(Boolean)
        .join(" · "),
      entityId: absent ? undefined : id,
    };
  }

  const result = await window.showQuickPick(
    [
      ...group("Added", added.map(item)),
      ...group("Removed", removed.map(item)),
    ],
    {
      title: `Target change on ${remote.name} · ${added.length} added · ${removed.length} removed · ${kept} unchanged`,
      placeHolder:
        "Saved version against this draft, before action-specific filtering. Select an entity to inspect it.",
      matchOnDescription: true,
    },
  );
  return current() ? result?.entityId : undefined;
}
