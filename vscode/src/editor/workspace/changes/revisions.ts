import type { Remote } from "../../../connection/session.ts";
import type { EditorAPI } from "../../drafts/draft.ts";
import { accessIssue } from "../../drafts/incoming.ts";
import type { LocalDraft } from "../../drafts/restore.ts";

export type RevisionState =
  "changed" | "current" | "replaced" | "inaccessible" | "unavailable";

export function blockedOriginal(state?: RevisionState) {
  return state === "replaced" || state === "inaccessible";
}

export async function checkRevisions(
  remote: Remote,
  entries: LocalDraft[],
  api: Pick<EditorAPI, "open">,
  current: () => boolean,
): Promise<Map<string, RevisionState>> {
  const states = new Map<string, RevisionState>();
  const seen = new Set<string>();
  let next = 0;
  let cancelled = false;

  async function worker() {
    while (!cancelled && next < entries.length) {
      if (!current()) {
        cancelled = true;
        return;
      }
      const { id, home, key, revision, ref } = entries[next++];
      if (
        home !== remote.home ||
        key.startsWith("new:") ||
        !revision ||
        seen.has(id)
      )
        continue;
      seen.add(id);
      try {
        // A reused entity ID or dashboard path can point to another document.
        const saved = await api.open(home, ref);
        states.set(
          id,
          saved.key !== key
            ? "replaced"
            : saved.revision === revision
              ? "current"
              : "changed",
        );
      } catch (error) {
        states.set(id, accessIssue(error) ?? "unavailable");
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(3, entries.length) }, worker),
  );
  return cancelled || !current() ? new Map() : states;
}
