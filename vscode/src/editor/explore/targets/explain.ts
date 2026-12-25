import { type QuickPickItem, QuickPickItemKind, window } from "vscode";

import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { countText, t } from "../../../i18n.ts";
import { errorCode } from "../../../protocol/values.ts";
import type { HomeData } from "../../home/home-data.ts";
import {
  type StepFilter,
  stepFilter,
  usable,
} from "../../targets/reach/step-filter.ts";
import type { TargetStep } from "../../targets/target-references.ts";
import { display } from "../inspection/attributes.ts";
import {
  compareTargetsAt,
  explanation,
  type Source,
  targetChange,
  targetPreview,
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

function request(
  remote: Remote,
  target: unknown,
  current: () => boolean,
  filter?: StepFilter,
) {
  return remote.client
    .request("explain_target", {
      target,
      ...(filter?.secondary && { primary_entities_only: false }),
    })
    .catch((error) => {
      if (!current()) return;
      if (errorCode(error) === "unknown_command")
        throw new Error(
          t("This version of Home Assistant cannot explain targets."),
        );
      throw error;
    });
}

// What the step takes of what its target reaches. Without a home that says so,
// everything counts and the text says so.
async function filterFor(
  data: HomeData | undefined,
  step: Pick<TargetStep, "scope" | "name">,
) {
  return data && stepFilter(data, step).catch(() => undefined);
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
      t(
        "Place the cursor on a target or its action. Aliases and ambiguous selections cannot be explained.",
      ),
    );
  const { target, unresolved, step } = preview;
  const lines = [0];
  if (unresolved.length)
    for (const match of text.matchAll(/\n/g)) lines.push(match.index + 1);
  let line = 0;
  const pending: Item[] = unresolved.map((location) => {
    while (lines[line + 1] <= location.start) line++;
    const field = location.field.replace("_id", "");
    return {
      label: t(location.exclude ? "Exclude {0}" : "Include {0}", t(field)),
      description: t("Template · Line {0}", lineOffset + line + 1),
      location,
    };
  });
  const filter = await filterFor(data, step);
  if (!current()) return;
  const [raw, inventory] = await Promise.all([
    target && request(remote, target, current, filter),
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
      return t("{0} {1} (missing)", t(type), id);
    return (
      t(type) +
      " " +
      (target?.name ? display(target.name) + " (" + id + ")" : id)
    );
  }
  const takes = usable(inventory && filter, inventory);
  const included: Item[] = [];
  const excluded: Item[] = [];
  const unused: Item[] = [];
  const missing: Item[] = [];
  for (const [id, reasons] of entities) {
    const entity = inventory?.states.get(id);
    const target = inventory?.registry.lookup("entity", id);
    const absent = inventory && !entity && !target;
    const removed = reasons.excludes.length > 0;
    const detail = [
      t("Included by {0}", reasons.includes.map(name).join(", ")),
    ];
    if (removed)
      detail.push(t("Removed by {0}", reasons.excludes.map(name).join(", ")));
    const title = entity?.name ?? target?.name ?? id;
    const destination = absent
      ? missing
      : removed
        ? excluded
        : takes(id)
          ? included
          : unused;
    destination.push({
      label: display(title),
      description: [title !== id && id, target?.disabled && t("Disabled")]
        .filter(Boolean)
        .join(" · "),
      detail: display(detail.join(" · "), 360),
      entityId: absent ? undefined : id,
    });
  }
  const unmatched = [
    ...empty.map((item) => ({
      label: name(item),
      description: t("No visible entities"),
    })),
    ...ineffective.map((item) => ({
      label: name(item),
      description: t("Exclusion removed nothing visible"),
    })),
  ];
  const result = await window.showQuickPick(
    [
      ...group(t("Unresolved"), pending),
      ...group(
        pending.length ? t("Possible matches") : t("Included"),
        included,
      ),
      ...group(t("Not for this step"), unused),
      ...group(t("Excluded"), excluded),
      ...group(t("Missing"), missing),
      ...group(t("No effect"), unmatched),
    ],
    {
      title: pending.length
        ? t(
            "Partial target on {0} · {1} unresolved",
            homeName(remote),
            pending.length,
          )
        : t(
            "Target on {0} · {1} included · {2} excluded",
            homeName(remote),
            included.length,
            excluded.length,
          ),
      placeHolder: pending.length
        ? t(
            "Templates can add or remove matches. Select a template to find it in YAML.",
          )
        : inventory && filter
          ? t("Select an entity to inspect it.")
          : t(
              "Before action-specific filtering. Select an entity to inspect it.",
            ),
      matchOnDetail: true,
      matchOnDescription: true,
    },
  );
  if (!current()) return;
  if (result?.location) reveal?.(result.location.start, result.location.end);
  return result?.entityId;
}

const refusals = {
  current: t(
    "Place the cursor on a static target or its action. Templates, aliases and ambiguous selections cannot be compared.",
  ),
  saved: t(
    "The saved version of this step has a target that cannot be explained, like a template.",
  ),
  moved: t(
    "This step cannot be matched to the saved version. Steps with the same action were added, removed or moved.",
  ),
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

  const { before, after, step } = comparison;
  const filter = await filterFor(data, step);
  if (!current()) return;
  const [previous, next, inventory] = await Promise.all([
    before && request(remote, before, current, filter),
    request(remote, after, current, filter),
    data?.inventory().catch(() => undefined),
  ]);
  if (!current()) return;

  const { added, removed, kept } = targetChange(
    before && explanation(previous),
    explanation(next),
    usable(inventory && filter, inventory),
  );
  if (!added.length && !removed.length) {
    void window.showInformationMessage(
      countText(
        kept,
        "The target reaches the same {0} entity as the saved version.",
        "The target reaches the same {0} entities as the saved version.",
      ),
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
        absent && t("Missing"),
        target?.disabled && t("Disabled"),
      ]
        .filter(Boolean)
        .join(" · "),
      entityId: absent ? undefined : id,
    };
  }

  const result = await window.showQuickPick(
    [
      ...group(t("Added"), added.map(item)),
      ...group(t("Removed"), removed.map(item)),
    ],
    {
      title: t(
        "Target change on {0} · {1} added · {2} removed · {3} unchanged",
        homeName(remote),
        added.length,
        removed.length,
        kept,
      ),
      placeHolder:
        inventory && filter
          ? t(
              "Saved version against this draft. Select an entity to inspect it.",
            )
          : t(
              "Saved version against this draft, before action-specific filtering. Select an entity to inspect it.",
            ),
      matchOnDescription: true,
    },
  );
  return current() ? result?.entityId : undefined;
}
