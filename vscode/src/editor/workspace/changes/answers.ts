import type { Remote } from "../../../connection/session.ts";
import type { LocalDraft } from "../../drafts/restore.ts";
import type { RevisionState } from "./revisions.ts";

export type Answer = { state: RevisionState; at: number };

// An answer is about the version a draft started from, so typing on does not
// change it. It ends when the tab of the draft has heard something else.
function question({ revision, conflict, accessIssue }: LocalDraft) {
  return JSON.stringify([revision, !!conflict, accessIssue ?? null]);
}

// What the home said about the drafts, and when it was asked.
export function revisionAnswers() {
  let home: string | undefined;
  let connection: Remote | undefined;
  const answers = new Map<string, Answer & { question: string }>();
  const asked = new Map<string, string>();

  return {
    // A home that dropped out keeps its answers, with their time. It is asked
    // again once it is back. Another home, or signing out, clears them.
    changeHome(next: string | undefined, remote: Remote | undefined) {
      if (next !== home) answers.clear();
      if (next !== home || remote !== connection) asked.clear();
      home = next;
      connection = remote;
    },

    // An open tab that heard about a change asks the home by itself.
    unasked(entries: LocalDraft[]) {
      return entries.filter(
        (entry) =>
          entry.home === connection?.home &&
          !entry.key.startsWith("new:") &&
          !!entry.revision &&
          !entry.conflict &&
          !entry.accessIssue &&
          asked.get(entry.id) !== question(entry),
      );
    },

    asking(entries: LocalDraft[]) {
      for (const entry of entries) asked.set(entry.id, question(entry));
    },

    askAgain(entries: LocalDraft[]) {
      for (const { id } of entries) asked.delete(id);
    },

    take(
      entries: LocalDraft[],
      states: ReadonlyMap<string, RevisionState>,
      at: number,
    ) {
      for (const entry of entries) {
        const state = states.get(entry.id);
        const known = answers.get(entry.id);
        if (!state || (known && known.at > at)) continue;
        answers.set(entry.id, { state, at, question: question(entry) });
      }
    },

    about(entries: LocalDraft[]): Map<string, Answer> {
      return new Map(
        entries.flatMap((entry) => {
          const answer = answers.get(entry.id);
          return answer?.question === question(entry)
            ? [[entry.id, answer] as const]
            : [];
        }),
      );
    },
  };
}
