import { t } from "../../../i18n.ts";
import { displayName } from "../../../connection/home.ts";
import type { DocumentKind, Draft } from "../../drafts/draft.ts";

export function managedFile(kind: DocumentKind): string | undefined {
  if (kind === "automation") return "automations.yaml";
  if (kind === "script") return "scripts.yaml";
  if (kind === "scene") return "scenes.yaml";
}

export function managedEdits(
  home: string,
  kind: "automation" | "script" | "scene",
  drafts: readonly { draft: Draft; dirty: boolean }[],
): string[] {
  const labels = new Set<string>();
  for (const { draft, dirty } of drafts) {
    if (
      draft.home !== home ||
      draft.kind !== kind ||
      draft.isNew ||
      (!dirty && !draft.snapshot)
    )
      continue;
    const label =
      draft.ref.id === draft.key ? "" : displayName(draft.ref.id, "");
    labels.add(
      label && label !== draft.key ? label : t("Managed {0}", t(kind)),
    );
  }
  return [...labels];
}
