import { compareText, t } from "../../../i18n.ts";
import { displayName, homeHost } from "../../../connection/home.ts";
import { blockedOriginal, type RevisionState } from "./revisions.ts";
import type { LocalDraft } from "../../drafts/restore.ts";

function homeLabel(home: string) {
  try {
    // Recovery metadata can outlive a connection. Never display a raw URL.
    if (/^https?:\/\//i.test(home)) return homeHost(home);
  } catch {
    // A malformed address should not hide drafts from other homes.
  }
  return t("Unknown home");
}

// Number visible homes first so missing recovery entries never renumber the tree.
export function draftHomeLabels(
  found: LocalDraft[],
  missing: LocalDraft[] = [],
) {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const entries of [found, missing]) {
    const homes = new Set(entries.map(({ home }) => home));
    for (const home of [...homes].sort((a, b) => compareText(a, b))) {
      if (labels.has(home)) continue;
      const host = homeLabel(home);
      const index = (counts.get(host) ?? 0) + 1;
      counts.set(host, index);
      labels.set(home, index === 1 ? host : host + " (" + index + ")");
    }
  }
  return labels;
}

const newKinds = {
  automation: "New automation",
  script: "New script",
  dashboard: "New dashboard",
  scene: "New scene",
};
const kinds = {
  automation: "Automation",
  script: "Script",
  dashboard: "Dashboard",
  scene: "Scene",
};

const revisions = {
  changed: [
    "Changed in Home Assistant",
    t("Review the changes in Home Assistant before saving this draft."),
  ],
  replaced: [
    "Replaced in Home Assistant",
    t("A different document now uses this ID in Home Assistant."),
  ],
  inaccessible: [
    "No longer editable",
    t(
      "Home Assistant could not find the original or no longer allows editing it here.",
    ),
  ],
  current: [
    "Original unchanged",
    t(
      "Home Assistant still has the version this draft started from. Your edits are local.",
    ),
  ],
  unavailable: [
    "Check unavailable",
    t("Could not check the version in Home Assistant."),
  ],
};

function child(entry: LocalDraft, revisionState?: RevisionState) {
  const { ref, creationPending, dirty } = entry;
  const fresh = entry.key.startsWith("new:");
  const kind = t((fresh ? newKinds : kinds)[ref.kind]);
  function caption(value?: string) {
    if (value === entry.key || value === entry.id) return;
    const name = displayName(value, "");
    if (
      !name ||
      name === entry.key ||
      name === entry.id ||
      /^(?:new:|!secret\b)|:\/\//i.test(name)
    )
      return;
    return name;
  }
  const reference = caption(ref.id);
  const label = caption(entry.name) ?? reference ?? kind;
  const identifier = !fresh && reference !== label ? reference : undefined;
  const status = dirty ? t("Unsaved changes") : t("Kept as a draft");
  const revision = revisionState && revisions[revisionState];
  const description = [
    creationPending && t("Creation unconfirmed"),
    revision && t(revision[0]),
    status,
    label !== kind && kind,
  ]
    .filter(Boolean)
    .join(" · ");
  const detail = [
    creationPending && t("Check Home Assistant before creating another copy."),
    revision?.[1],
    blockedOriginal(revisionState) &&
      t("Duplicate this draft to keep your edits in a new document."),
    identifier,
    dirty
      ? t("This editor has unsaved changes.")
      : t("VS Code keeps this draft. It is not in Home Assistant yet."),
    !fresh &&
      entry.hasOriginal === false &&
      t("No local original is available for comparison."),
  ]
    .filter(Boolean)
    .join("\n");
  return {
    entry,
    label,
    identifier,
    description,
    detail,
    ...(revisionState && { revisionState }),
  };
}

function conflict(state?: RevisionState) {
  return state === "changed" || blockedOriginal(state);
}

export function draftGroups(
  found: LocalDraft[],
  activeHome?: string,
  checked?: ReadonlyMap<string, RevisionState>,
) {
  const groups = new Map<string, ReturnType<typeof child>[]>();
  for (const entry of found) {
    const children = groups.get(entry.home) ?? [];
    const state =
      entry.home === activeHome && !entry.key.startsWith("new:")
        ? (checked?.get(entry.id) ??
          entry.accessIssue ??
          (entry.conflict ? "changed" : undefined))
        : undefined;
    children.push(child(entry, state));
    groups.set(entry.home, children);
  }
  const labels = draftHomeLabels(found);
  return [...groups]
    .map(([home, children]) => {
      const label = labels.get(home)!;
      children.sort(
        (a, b) =>
          Number(!!b.entry.creationPending) -
            Number(!!a.entry.creationPending) ||
          Number(conflict(b.revisionState)) -
            Number(conflict(a.revisionState)) ||
          Number(b.entry.dirty) - Number(a.entry.dirty) ||
          compareText(a.label, b.label) ||
          compareText(a.entry.id, b.entry.id),
      );
      return { home, label, children };
    })
    .sort(
      (a, b) =>
        Number(b.home === activeHome) - Number(a.home === activeHome) ||
        compareText(a.label, b.label),
    );
}
