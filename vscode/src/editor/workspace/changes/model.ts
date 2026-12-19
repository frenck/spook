import { displayName, homeHost } from "../../../connection/home.ts";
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

const kinds = {
  automation: "Automation",
  script: "Script",
  dashboard: "Dashboard",
};

function child(entry: LocalDraft) {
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
  const status = dirty ? "Unsaved changes" : "Saved locally";
  const description = [
    creationPending && "Creation unconfirmed",
    status,
    label !== kind && kind,
  ]
    .filter(Boolean)
    .join(" · ");
  const detail = [
    creationPending && "Check Home Assistant before creating another copy.",
    !fresh && reference && reference !== label && reference,
    dirty
      ? "This editor has unsaved changes."
      : "This draft is saved locally in VS Code.",
    !fresh &&
      entry.hasOriginal === false &&
      "No local original is available for comparison.",
  ]
    .filter(Boolean)
    .join("\n");
  return { entry, label, description, detail };
}

export function draftGroups(found: LocalDraft[], activeHome?: string) {
  const groups = new Map<string, ReturnType<typeof child>[]>();
  for (const entry of found) {
    const children = groups.get(entry.home) ?? [];
    children.push(child(entry));
    groups.set(entry.home, children);
  }
  const counts = new Map<string, number>();
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([home, children]) => {
      const host = homeLabel(home);
      const index = (counts.get(host) ?? 0) + 1;
      counts.set(host, index);
      const label = index === 1 ? host : host + " (" + index + ")";
      children.sort(
        (a, b) =>
          Number(!!b.entry.creationPending) -
            Number(!!a.entry.creationPending) ||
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
