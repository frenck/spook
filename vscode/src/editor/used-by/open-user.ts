import { Range, type TextDocument, Uri, window, workspace } from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { tellAway } from "../away-notice.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import { type User, usersIn } from "./count.ts";
import type { Target } from "./users.ts";

type Options = {
  current(): Remote | undefined;
  away(): Away | undefined;
  lookup(uri: Uri): Draft | undefined;
  openReference(
    remote: Remote,
    ref: DocumentRef,
    key: string,
  ): Promise<TextDocument | undefined>;
  // Home Assistant loads it from a file, and only knows its name.
  openLoaded(remote: Remote, ref: DocumentRef, key?: string): Promise<void>;
};

async function show(doc: TextDocument, start = 0) {
  const at = doc.positionAt(start);
  await window.showTextDocument(doc, {
    preview: false,
    selection: new Range(at, at),
  });
}

// Goes to somebody who uses it, right at the place where that happens.
export function userOpener(options: Options) {
  const { current, away, lookup, openReference, openLoaded } = options;

  // Another home can have one with the same key, and its draft can still be open.
  function onScreen(key: string, ref: DocumentRef, home?: string) {
    return workspace.textDocuments.find((doc) => {
      const draft = !doc.isClosed && lookup(doc.uri);
      return (
        draft &&
        draft.home === home &&
        draft.key === key &&
        draft.kind === ref.kind &&
        !draft.accessIssue
      );
    });
  }

  return async ({ kind, place, start }: User, target: Target) => {
    if ("path" in place)
      return show(
        await workspace.openTextDocument(Uri.parse(place.uri)),
        start,
      );

    const remote = current();
    const gone = away();
    if ("entity" in place) {
      if (gone) return tellAway(gone);
      if (remote && (kind === "automation" || kind === "script"))
        await openLoaded(remote, { kind, id: place.entity }, place.key);
      return;
    }

    const { ref, key } = place;
    const doc =
      onScreen(key, ref, remote?.home ?? gone?.home) ??
      (remote && (await openReference(remote, ref, key)));
    if (!doc) return gone && tellAway(gone);
    // Somebody can have changed it since it was counted.
    const [found] = usersIn({ ref, key, text: doc.getText() }, target);
    await show(doc, found?.start);
  };
}
