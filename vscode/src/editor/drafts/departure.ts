import { window } from "vscode";
import type { DraftFiles } from "../workspace/draft-files.ts";

type Action = "signOut" | "forget";
type Changes = Awaited<ReturnType<DraftFiles["localChanges"]>>;

async function confirm(
  home: string,
  action: Action,
  { found, unreadable }: Changes,
) {
  const forget = action === "forget";
  const count = found.length;
  if (!forget && !count && !unreadable) return "leave";

  const lines = [home];
  if (count) {
    lines.push(
      count === 1
        ? "This workspace has one unpublished draft for this home."
        : `This workspace has ${count} unpublished drafts for this home.`,
    );
    const dirty = found.filter((entry) => entry.dirty).length;
    if (dirty)
      lines.push(
        dirty === 1
          ? "One editor has unsaved changes."
          : `${dirty} editors have unsaved changes.`,
      );
    lines.push(
      "Your drafts stay here. Reconnect to save them to Home Assistant.",
    );
  }
  if (unreadable)
    lines.push(
      "Some recovery copies in this workspace could not be checked. They will stay on this device.",
    );
  if (forget)
    lines.push(
      "This removes the saved sign-in from this device. The session stays valid in Home Assistant until you revoke it in your profile.",
    );
  const proceed = forget ? "Forget" : "Sign Out";
  const review = "Review Drafts";
  const choice = await window.showWarningMessage(
    forget
      ? "Forget this home on this device?"
      : count
        ? "Sign out with unpublished drafts?"
        : "Sign out without checking all drafts?",
    { modal: true, detail: lines.join("\n\n") },
    ...(count ? [review] : []),
    proceed,
  );
  if (choice === review) return "review";
  if (choice === proceed) return "leave";
}

// Track writes by home, even when a tab closes or a first save replaces its draft.
export function draftDeparture(
  files: Pick<DraftFiles, "localChanges">,
  review: (home: string) => Promise<void>,
) {
  const writes = new Map<string, number>();
  const leaving = new Set<string>();

  async function writing(home: string, write: () => Promise<void>) {
    if (leaving.has(home))
      throw new Error("Wait for the session change to finish, then try again.");
    writes.set(home, (writes.get(home) ?? 0) + 1);
    try {
      await write();
    } finally {
      const remaining = writes.get(home)! - 1;
      if (remaining) writes.set(home, remaining);
      else writes.delete(home);
    }
  }

  async function depart(
    home: string,
    action: Action,
    leave: () => Promise<void>,
  ) {
    if (leaving.has(home)) return;
    if (writes.has(home)) {
      void window.showWarningMessage(
        "A document is being updated on this home. Wait for it to finish, then try again.",
      );
      return;
    }
    leaving.add(home);
    let choice;
    try {
      const changes = await files
        .localChanges(undefined, home)
        .catch(() => ({ found: [], unreadable: 1 }));
      choice = await confirm(home, action, changes);
      if (choice === "leave") await leave();
    } finally {
      leaving.delete(home);
    }
    if (choice === "review") await review(home);
  }
  return { writing, depart };
}
