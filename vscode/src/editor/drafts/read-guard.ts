import type { TextDocument, Uri } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Draft } from "./draft.ts";

export type ReadGuard = ReturnType<typeof readGuards>;

// Gives a check for after every wait. It fails once the person typed, or when
// the draft or the connection is not the same one any more.
export function readGuards(
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
) {
  return function readGuard(doc: TextDocument, draft: Draft) {
    const remote = current();
    const { revision, ref } = draft;
    const version = doc.version;
    function check(expectedVersion = version, expectedRevision = revision) {
      if (
        !remote ||
        remote.home !== draft.home ||
        current() !== remote ||
        lookup(doc.uri) !== draft ||
        draft.ref !== ref ||
        doc.isClosed ||
        doc.version !== expectedVersion ||
        draft.revision !== expectedRevision
      )
        throw new Error(t("The draft or connection changed. Try again."));
    }
    check();
    return check;
  };
}
