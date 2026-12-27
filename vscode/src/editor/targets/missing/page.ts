import type { TextDocument } from "vscode";

import { t } from "../../../i18n.ts";
import {
  availableReplacement,
  type EntityRenames,
  type Inventory,
} from "../target-health.ts";
import { checkReplaceable } from "../target-repairs.ts";
import type { TargetSource } from "../target-source.ts";
import { catalogsFor, fitsWhereUsed } from "./fits.ts";
import { independent, type MissingItem, missingItems } from "./items.ts";
import { placesOf, usesText } from "./uses.ts";

export type Targets = {
  resolve: (doc: TextDocument) => Promise<TargetSource | undefined>;
  renamed: EntityRenames["lookup"];
};

// What this home does not have, next to what it does have.
export type MissingTargets = { inventory: Inventory; items: MissingItem[] };

// Everything the questions need to know about the text as it is now.
export async function readPage(
  doc: TextDocument,
  { resolve, renamed }: Targets,
) {
  const { version } = doc;
  const text = doc.getText();
  const source = await resolve(doc);
  if (!source) throw new Error(t("Could not verify the current targets."));
  const { data, kind, sections } = source;

  const current = () =>
    !doc.isClosed &&
    doc.version === version &&
    source.current() &&
    !source.busy?.();
  function check() {
    if (current()) return;
    throw new Error(
      doc.isClosed || doc.version !== version
        ? t("The YAML changed while you were choosing.")
        : t("The connection to your home changed while you were choosing."),
    );
  }

  check();
  checkReplaceable(text, kind);
  const references = independent(doc, source);
  const places = placesOf(text, kind, sections);
  const catalogs = await catalogsFor(data, places);
  check();

  return {
    text,
    kind,
    current,
    check,
    async missing(): Promise<MissingTargets> {
      const inventory = await data.inventory().catch(() => undefined);
      check();
      if (!inventory)
        throw new Error(t("Could not verify the current targets."));
      const items = missingItems(references, inventory, { lookup: renamed });
      return { inventory, items };
    },
    forget: () => data.invalidateTargets(),
    about(item: MissingItem, inventory: Inventory) {
      const { renamedTo } = item;
      const away =
        renamedTo && !availableReplacement(inventory, "entity", renamedTo);
      return [
        usesText(places, item),
        ...(away ? [t("Renamed to {0}, which is disabled.", renamedTo)] : []),
        ...(source.ignored?.(item) ? [t("Ignored in Spook’s panel.")] : []),
      ];
    },
    fits: (item: MissingItem, inventory: Inventory) =>
      fitsWhereUsed(item, places, catalogs, inventory),
  };
}
export type Page = Awaited<ReturnType<typeof readPage>>;
