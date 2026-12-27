import { Location, Range, type Uri, workspace } from "vscode";

import type { Draft } from "../drafts/draft.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import type { SearchFile, SearchResults } from "./home-search.ts";

function buffers() {
  return new Map(
    workspace.textDocuments
      .filter((doc) => !doc.isClosed && doc.uri.scheme === "spook")
      .map((doc) => [doc.uri.toString(), doc]),
  );
}

export async function managedLocations(
  home: string,
  hits: SearchResults["hits"],
  lookup: (uri: Uri) => Draft | undefined,
  referenceUri: DraftFiles["referenceUri"],
  valid: () => boolean,
) {
  if (!valid()) return;
  const before = buffers();
  const files = new Set(hits.map(({ file }) => file));
  const uris = new Map<SearchFile, Uri>();
  const owners = new Map<string, SearchFile>();
  for (const file of files) {
    const uri = await referenceUri(home, file.ref, file.key, file.local).catch(
      () => undefined,
    );
    if (!valid()) return;
    if (!uri) continue;
    const key = uri.toString();
    // A new item keeps the address of its draft, which can still have a copy.
    const other = owners.get(key);
    if (other) {
      uris.delete(other);
      continue;
    }
    owners.set(key, file);
    uris.set(file, uri);
  }

  // Resolving a closed tab address may outlive edits to another result.
  // Never reuse an open buffer's offsets after it closed or changed.
  const current = buffers();
  for (const [file, uri] of uris) {
    const key = uri.toString();
    const doc = current.get(key);
    if (!doc) {
      if (before.has(key)) uris.delete(file);
      continue;
    }
    const draft = lookup(doc.uri);
    if (
      draft?.home !== home ||
      draft.kind !== file.ref.kind ||
      draft.key !== file.key ||
      doc.getText() !== file.text
    )
      uris.delete(file);
  }

  const locations: Location[] = [];
  for (const { file, match } of hits) {
    const uri = uris.get(file);
    if (uri)
      locations.push(
        new Location(
          uri,
          new Range(match.line, match.start, match.line, match.end),
        ),
      );
  }
  return { locations, truncated: uris.size !== files.size };
}
