import type { Memento } from "vscode";
import { identity, parseDraft, type Draft } from "../drafts/draft.ts";
import { noteOffers, type NoteOffer } from "./notes.ts";
import { reviewRoundTrip, summarize, type RoundTripReview } from "./review.ts";

// "publish" goes ahead once, "remember" goes ahead and stops asking about these
// exact losses for this object. "notes" first moves the comments that have a
// place to go. Anything else cancels the publish.
export type RoundTripChoice = "publish" | "remember" | "notes" | undefined;

type Options = {
  globalState: Pick<Memento, "get" | "update">;
  // The prompt belongs to the caller: this module never opens UI itself.
  ask: (review: RoundTripReview, draft: Draft) => Thenable<RoundTripChoice>;
};

const KEY = "spook.roundTrip.acknowledged";
const OBJECTS = 200;
const PER_OBJECT = 500;

// Call before draft.publish. Resolves true when the publish may proceed, and
// with the comments to keep as notes when those have to move first.
export function roundTripGuard({ globalState, ask }: Options) {
  let writes = Promise.resolve();

  function stored(): Record<string, string[]> {
    const value = globalState.get<unknown>(KEY);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};

    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string[]] =>
          Array.isArray(entry[1]) &&
          entry[1].every((item) => typeof item === "string"),
      ),
    );
  }

  async function confirm(
    draft: Draft,
    submitted: string,
    offerNotes = true,
  ): Promise<boolean | NoteOffer[]> {
    // Invalid YAML is publish's to report, with its own message.
    try {
      parseDraft(submitted, draft.kind);
    } catch {
      return true;
    }

    const review = reviewRoundTrip(submitted, {
      kind: draft.kind,
      base: draft.original,
    });
    if (!review) return true;

    const object = await identity(draft.home, draft.kind, draft.key);
    const acknowledged = new Set(stored()[object] ?? []);
    const hashes = await Promise.all(
      review.losses.map((loss) => digest(loss.fingerprint)),
    );
    const fresh = review.losses.filter(
      (_, index) => !acknowledged.has(hashes[index]),
    );
    const remaining = summarize(
      fresh,
      draft.kind,
      offerNotes ? noteOffers(submitted, draft.kind) : [],
    );
    if (!remaining) return true;

    const choice = await ask(remaining, draft);
    if (choice === "notes") return remaining.notes;
    if (choice === "remember")
      await remember(object, [...acknowledged, ...hashes]);

    return choice === "publish" || choice === "remember";
  }

  function remember(object: string, fingerprints: string[]) {
    writes = writes
      .then(async () => {
        // Newest last, so the oldest objects fall off first.
        const kept = Object.entries(stored())
          .filter(([key]) => key !== object)
          .slice(-(OBJECTS - 1));
        await globalState.update(
          KEY,
          Object.fromEntries([
            ...kept,
            [object, [...new Set(fingerprints)].slice(-PER_OBJECT)],
          ]),
        );
      })
      .catch(() => {
        // Remembering is a courtesy. The person already chose to publish.
      });
    return writes;
  }

  return { confirm };
}

// Store hashes, not comment text: global state outlives the draft.
async function digest(fingerprint: string) {
  const bytes = new TextEncoder().encode(fingerprint);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash).slice(0, 12), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
