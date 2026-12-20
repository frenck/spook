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
  return "Unknown home";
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
    for (const home of [...homes].sort((a, b) => a.localeCompare(b))) {
      if (labels.has(home)) continue;
      const host = homeLabel(home);
      const index = (counts.get(host) ?? 0) + 1;
      counts.set(host, index);
      labels.set(home, index === 1 ? host : host + " (" + index + ")");
    }
  }
  return labels;
}

const kinds = {
  automation: "Automation",
  script: "Script",
  dashboard: "Dashboard",
};

const revisions = {
  changed: [
    "Changed in Home Assistant",
    "Review the changes in Home Assistant before saving this draft.",
  ],
  replaced: [
    "Replaced in Home Assistant",
    "A different document now uses this ID in Home Assistant.",
  ],
  inaccessible: [
    "No longer editable",
    "Home Assistant could not find the original or no longer allows editing it here.",
  ],
  current: [
    "Original unchanged",
    "Home Assistant still has the version this draft started from. Your edits are local.",
  ],
  unavailable: [
    "Check unavailable",
    "Could not check the version in Home Assistant.",
  ],
};

function child(entry: LocalDraft, revisionState?: RevisionState) {
  const { ref, creationPending, dirty } = entry;
  const fresh = entry.key.startsWith("new:");
  const kind = fresh ? "New " + ref.kind : kinds[ref.kind];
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
  const status = dirty ? "Unsaved changes" : "Saved locally";
  const revision = revisionState && revisions[revisionState];
  const description = [
    creationPending && "Creation unconfirmed",
    revision?.[0],
    status,
    label !== kind && kind,
  ]
    .filter(Boolean)
    .join(" · ");
  const detail = [
    creationPending && "Check Home Assistant before creating another copy.",
    revision?.[1],
    blockedOriginal(revisionState) &&
      "Duplicate this draft to keep your edits in a new document.",
    identifier,
    dirty
      ? "This editor has unsaved changes."
      : "This draft is saved locally in VS Code.",
    !fresh &&
      entry.hasOriginal === false &&
      "No local original is available for comparison.",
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
          a.label.localeCompare(b.label) ||
          a.entry.id.localeCompare(b.entry.id),
      );
      return { home, label, children };
    })
    .sort(
      (a, b) =>
        Number(b.home === activeHome) - Number(a.home === activeHome) ||
        a.label.localeCompare(b.label),
    );
}
