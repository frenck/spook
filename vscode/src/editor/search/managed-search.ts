import { type Uri, workspace } from "vscode";

import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import {
  savedFiles,
  type SearchFile,
  searchFiles,
  type SearchMode,
} from "./home-search.ts";
import { recoveredFiles } from "./recovered.ts";

// Searches what Home Assistant manages: what is saved, with the drafts that
// are open or kept from before in place of their saved version.
export function managedSearch(
  lookup: (uri: Uri) => Draft | undefined,
  sources: { files: DraftFiles; homeData?: () => HomeData | undefined },
) {
  function openFiles(home: string) {
    const files: SearchFile[] = [];
    for (const doc of workspace.textDocuments) {
      const draft = lookup(doc.uri);
      if (!doc.isClosed && draft?.home === home)
        files.push({ ref: draft.ref, key: draft.key, text: doc.getText() });
    }
    return files;
  }

  async function managed(
    remote: Remote,
    query: string,
    mode: SearchMode,
    valid: () => boolean,
  ) {
    const home = sources.homeData?.();
    const verified =
      mode === "reference" &&
      query.startsWith("script.") &&
      home?.supportsScriptIdentities;
    const registry = verified
      ? await home.scripts().catch(() => undefined)
      : undefined;
    if (!valid()) return;
    const action = verified ? (registry?.action(query) ?? null) : undefined;
    const terms = action && action !== query ? [query, action] : [query];
    // A question without an answer makes the result a failed one, see below.
    const [saved, recovered] = await Promise.all([
      Promise.all(
        terms.map((term) =>
          savedFiles(remote, term, mode === "text").catch(() => undefined),
        ),
      ),
      recoveredFiles(remote.home, sources.files, valid).catch(() => undefined),
    ]);
    if (!valid()) return;
    if (
      registry &&
      ((await home?.scripts().catch(() => undefined)) !== registry || !valid())
    )
      return;
    const failed =
      (verified && !registry) || saved.includes(undefined) || !recovered;
    // Without a recovery index we cannot tell which saved texts are obsolete.
    const result = searchFiles(
      {
        files: recovered ? saved.flatMap((result) => result?.files ?? []) : [],
        truncated:
          failed ||
          saved.some((result) => result?.truncated) ||
          recovered.truncated,
      },
      [...(recovered?.files ?? []), ...openFiles(remote.home)],
      query,
      mode,
      500,
      action,
    );
    return { ...result, failed };
  }

  return { openFiles, managed };
}
