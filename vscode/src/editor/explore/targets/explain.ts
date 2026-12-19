import { QuickPickItemKind, window, type QuickPickItem } from "vscode";
import type { Remote } from "../../../connection/session.ts";
import type { HomeData } from "../../home/home-data.ts";
import { display } from "../inspection/attributes.ts";
import {
  compareTargetsAt,
  explanation,
  targetAt,
  targetChange,
  type Source,
} from "./target-explanation.ts";

type Item = QuickPickItem & { entityId?: string };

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
): Promise<string | undefined> {
  if (!current()) return;
  const target = targetAt(text, offset);
  if (!target)
    throw new Error(
      "Place the cursor on a static target or its action. Templates, aliases and ambiguous selections cannot be explained.",
    );
  const [raw, inventory] = await Promise.all([
    request(remote, target, current),
    data?.inventory().catch(() => undefined),
  ]);
  if (!current()) return;
  const { entities, empty, ineffective } = explanation(raw);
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
      ...group("Included", included),
      ...group("Excluded", excluded),
      ...group("Missing", missing),
      ...group("No effect", unmatched),
    ],
    {
      title: `Target on ${remote.name} · ${included.length} included · ${excluded.length} excluded`,
      placeHolder:
        "Before action-specific filtering. Select an entity to inspect it.",
      matchOnDetail: true,
      matchOnDescription: true,
    },
  );
  return current() ? result?.entityId : undefined;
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
