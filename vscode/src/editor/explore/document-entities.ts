import { type QuickPickItem, QuickPickItemKind, window } from "vscode";

import { countText, t } from "../../i18n.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { reading } from "../watch/reading.ts";
import { entityUses } from "./entity-at.ts";
import { display } from "./inspection/attributes.ts";
import type { Leaf } from "./tree/inventory.ts";

type Row = QuickPickItem & { id?: string };

export async function pickDocumentEntity(
  text: string,
  kind: DocumentKind,
  entities: ReadonlyMap<string, Leaf>,
): Promise<string | undefined> {
  return pickEntityUse(entityUses(text, kind), kind, entities);
}

export async function pickEntityUse(
  references: readonly { id: string }[] | undefined,
  kind: string,
  entities: ReadonlyMap<string, Leaf>,
) {
  const uses = new Map<string, number>();
  for (const { id } of references ?? []) uses.set(id, (uses.get(id) ?? 0) + 1);
  if (!uses.size) {
    void window.showInformationMessage(
      references
        ? t("No literal entity references found in this {0}.", t(kind))
        : t("Resolve YAML errors before listing entity references."),
    );
    return;
  }
  const groups: Record<string, Row[]> = {
    "Not found on this home": [],
    "Disabled or unavailable": [],
    "Current states": [],
  };
  for (const [id, count] of uses) {
    const leaf = entities.get(id);
    const group = !leaf
      ? "Not found on this home"
      : leaf.disabled ||
          !leaf.entity ||
          ["unavailable", "unknown"].includes(leaf.entity.state)
        ? "Disabled or unavailable"
        : "Current states";
    groups[group].push({
      id,
      label: leaf ? display(leaf.name) : id,
      description: leaf
        ? reading(leaf)
        : t("Check the ID or the connected home"),
      detail: [
        leaf && leaf.name !== id && id,
        countText(count, "{0} use", "{0} uses"),
        leaf?.detail && display(leaf.detail),
      ]
        .filter(Boolean)
        .join(" · "),
    });
  }
  const items = Object.entries(groups).flatMap(([label, rows]): Row[] =>
    rows.length
      ? [{ kind: QuickPickItemKind.Separator, label: t(label) }, ...rows]
      : [],
  );
  const picked = await window.showQuickPick(items, {
    title: t("Entities in this {0} · {1}", t(kind), uses.size),
    placeHolder: t("Find a literal reference by name, ID, state or location"),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  return picked?.id;
}
