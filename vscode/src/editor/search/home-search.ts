import type { LocalDraft } from "../drafts/restore.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import { render, type DocumentRef } from "../drafts/draft.ts";
import { referenceMatches, textMatches } from "./search-matches.ts";
import { WorkspaceIndex } from "../workspace/workspace-model.ts";

export type SearchFile = {
  local?: LocalDraft;
  ref: DocumentRef;
  key: string;
  text: string;
};
export type SearchMode = "text" | "reference" | "dashboard";
export type SearchResults = ReturnType<typeof searchFiles>;

export async function savedFiles(remote: Remote, query: string) {
  if (!remote.client.result.capabilities.includes("editor.search"))
    throw new Error(
      "Update Spook in Home Assistant and reconnect to search managed YAML.",
    );
  if (!query.trim() || query.length > 200 || /[\r\n]/.test(query))
    throw new Error("Enter a search term of up to 200 characters on one line.");
  const result = await remote.client.request<unknown>("spook/editor/search", {
    query,
  });
  return readFiles(result);
}

export function readFiles(result: unknown) {
  if (
    !mapping(result) ||
    !Array.isArray(result.files) ||
    typeof result.truncated !== "boolean"
  )
    throw new Error("Invalid document list from Home Assistant.");
  // Validate addresses exactly as we do for the virtual filesystem.
  new WorkspaceIndex(result.files);
  const files: SearchFile[] = result.files.map(
    ({ kind, id, key, config, revision }) => {
      if (!mapping(config) || typeof revision !== "string" || !revision)
        throw new Error("Invalid document from Home Assistant.");
      return { ref: { kind, id }, key, text: render(config) };
    },
  );
  return { files, truncated: result.truncated };
}

function identity(file: SearchFile) {
  return file.ref.kind + ":" + file.key;
}

export function overlayFiles(saved: SearchFile[], open: SearchFile[]) {
  // Overlay even buffers that no longer contain the search term.
  const files = new Map(saved.map((file) => [identity(file), file]));
  for (const file of open) files.set(identity(file), file);
  return [...files.values()];
}

export function searchFiles(
  saved: { files: SearchFile[]; truncated: boolean },
  open: SearchFile[],
  query: string,
  mode: SearchMode,
  limit = 500,
) {
  const files = overlayFiles(saved.files, open);
  let truncated = saved.truncated;
  const hits = [];
  let remaining = limit;
  for (const file of files) {
    const budget = remaining + 1;
    const matches =
      mode === "reference"
        ? referenceMatches(file.text, query, remaining + 1)
        : textMatches(file.text, query, budget);
    const lines = mode === "dashboard" ? file.text.split(/\r?\n/) : [];
    for (const match of matches) {
      if (mode === "dashboard") {
        const line = lines[match.line];
        if (
          line.slice(match.start, match.end) !== query ||
          /[a-zA-Z0-9_-]/.test(line[match.end] ?? "")
        )
          continue;
      }
      if (!remaining) return { hits, truncated: true };
      hits.push({ file, match });
      remaining--;
    }
    if (mode === "dashboard" && matches.length === budget) truncated = true;
  }
  return { hits, truncated };
}

export function documentQuery(ref: DocumentRef) {
  return ref.kind === "dashboard"
    ? { query: "/" + ref.id, mode: "dashboard" as const }
    : { query: ref.id, mode: "reference" as const };
}

// A local edit may remove a reference that is still active in Home Assistant.
// Deletion checks the saved documents and excludes the item being deleted.
export async function deletionImpact(
  remote: Remote,
  ref: DocumentRef,
  key: string,
) {
  const { query, mode } = documentQuery(ref);
  const saved = await savedFiles(remote, query);
  saved.files = saved.files.filter(
    (file) => file.key !== key || file.ref.kind !== ref.kind,
  );
  const result = searchFiles(saved, [], query, mode);
  const ids = [...new Set(result.hits.map((hit) => hit.file.ref.id))];
  const detail = ids.length
    ? "Possible references in saved YAML: " +
      ids.slice(0, 3).join(", ") +
      (ids.length > 3 ? " and " + (ids.length - 3) + " more." : ".")
    : "No literal references found in the saved YAML checked.";
  return {
    query,
    result,
    detail:
      detail +
      (result.truncated ? " Results are partial." : "") +
      " Dynamic references and unmanaged files may be missed.",
  };
}
