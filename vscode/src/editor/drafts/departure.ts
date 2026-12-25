import { window } from "vscode";

import { t } from "../../i18n.ts";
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
        ? t("This workspace has one unpublished draft for this home.")
        : t("This workspace has {0} unpublished drafts for this home.", count),
    );
    const dirty = found.filter((entry) => entry.dirty).length;
    if (dirty)
      lines.push(
        dirty === 1
          ? t("One editor has unsaved changes.")
          : t("{0} editors have unsaved changes.", dirty),
      );
    lines.push(
      t("Your drafts stay here. Reconnect to save them to Home Assistant."),
    );
  }
  if (unreadable)
    lines.push(
      t(
        "Some recovery copies in this workspace could not be checked. They will stay on this device.",
      ),
    );
  if (forget)
    lines.push(
      t(
        "This removes the saved sign-in from this device. The session stays valid in Home Assistant until you revoke it in your profile.",
      ),
    );
  lines.push(
    t("Earlier versions of its items on this device are deleted as well."),
  );
  const proceed = {
    title: forget ? t("Forget") : t("Sign Out"),
    id: "leave" as const,
  };
  const review = { title: t("Review Drafts"), id: "review" as const };
  const choice = await window.showWarningMessage<
    typeof review | typeof proceed
  >(
    forget
      ? t("Forget this home on this device?")
      : count
        ? t("Sign out with unpublished drafts?")
        : t("Sign out without checking all drafts?"),
    { modal: true, detail: lines.join("\n\n") },
    ...(count ? [review] : []),
    proceed,
  );
  return choice?.id;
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
      throw new Error(
        t("Wait for the session change to finish, then try again."),
      );
    writes.set(home, (writes.get(home) ?? 0) + 1);
    try {
      await write();
    } finally {
      const remaining = (writes.get(home) ?? 1) - 1;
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
        t(
          "An item is being updated on this home. Wait for it to finish, then try again.",
        ),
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
