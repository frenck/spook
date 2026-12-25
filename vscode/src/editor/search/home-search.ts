import {
  isMap,
  isScalar,
  LineCounter,
  parseDocument,
  type YAMLMap,
} from "yaml";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { actionSteps } from "../automations/automation-rows.ts";
import { dashboardCalls } from "../dashboards/dashboard-calls.ts";
import { type DocumentRef, render } from "../drafts/draft.ts";
import type { LocalDraft } from "../drafts/restore.ts";
import { directScript } from "../scripts/identities.ts";
import { requireSpook } from "../too-old.ts";
import { WorkspaceIndex } from "../workspace/workspace-model.ts";
import {
  match,
  referenceMatches,
  type SearchMatch,
  textMatches,
} from "./search-matches.ts";

export type SearchFile = {
  local?: LocalDraft;
  label?: string;
  ref: DocumentRef;
  key: string;
  text: string;
};
export type SearchMode = "text" | "reference" | "dashboard";
// Failed: part of the home gave no answer at all, so asking again can help.
// Limited: more matches than the list holds, which is not a gap in the reading.
export type SearchResults = {
  hits: { file: SearchFile; match: SearchMatch }[];
  truncated: boolean;
  limited?: boolean;
  failed?: boolean;
};

export async function savedFiles(
  remote: Remote,
  query: string,
  includeScenes = false,
) {
  requireSpook(remote, "editor.search", "search");
  if (!query.trim() || query.length > 200 || /[\r\n]/.test(query))
    throw new Error(
      t("Enter a search term of up to 200 characters on one line."),
    );
  const result = await remote.client.request<unknown>("spook/editor/search", {
    query,
    ...(includeScenes &&
    remote.client.result.capabilities.includes("editor.search_scenes")
      ? { include_scenes: true }
      : {}),
  });
  return readFiles(result);
}

export function readFiles(result: unknown) {
  if (
    !mapping(result) ||
    !Array.isArray(result.files) ||
    typeof result.truncated !== "boolean"
  )
    throw new Error(t("Invalid item list from Home Assistant."));
  // Validate addresses exactly as we do for the virtual filesystem.
  new WorkspaceIndex(result.files);
  const files: SearchFile[] = result.files.map(
    ({ kind, id, key, config, revision }) => {
      if (!mapping(config) || typeof revision !== "string" || !revision)
        throw new Error(t("Invalid item from Home Assistant."));
      const name =
        config[
          kind === "dashboard" ? "title" : kind === "scene" ? "name" : "alias"
        ];
      const label = typeof name === "string" && name.trim() ? name : undefined;
      return { ref: { kind, id }, key, text: render(config), label };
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

// A renamed script keeps its key in the actions that call it, so its saved uses
// are behind two spellings.
export async function savedUses(
  remote: Remote,
  id: string,
  scriptAction?: string | null,
  includeScenes = false,
) {
  const queries =
    scriptAction && scriptAction !== id ? [id, scriptAction] : [id];
  const found = await Promise.all(
    queries.map((query) => savedFiles(remote, query, includeScenes)),
  );
  return {
    files: overlayFiles(
      found.flatMap(({ files }) => files),
      [],
    ),
    truncated: found.some(({ truncated }) => truncated),
  };
}

function* actionSlots(root: YAMLMap, dashboard: boolean) {
  if (dashboard) {
    for (const { node } of dashboardCalls(root)) yield node;
    return;
  }
  if (root.has("use_blueprint") || root.has("blueprint")) return;
  for (const step of actionSteps(root)) {
    if (step.tag || step.has("action") === step.has("service")) continue;
    const node = step.get(step.has("action") ? "action" : "service", true);
    if (isScalar(node)) yield node;
  }
}

// A registry rename only changes entity references. Direct actions still use
// the script key, which can now spell a different script's entity ID.
function scriptMatches(
  file: SearchFile,
  id: string,
  action: string | null,
  budget: number,
) {
  const { text } = file;
  if (!text.includes(id) && (!action || !text.includes(action))) return [];
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, logLevel: "error" });
  if (!isMap(doc.contents)) return referenceMatches(text, id, budget);
  const sources = text.split(/\r?\n/);
  const calls: SearchMatch[] = [];
  const excluded = new Set<string>();
  for (const node of actionSlots(doc.contents, file.ref.kind === "dashboard")) {
    if (
      !node.range ||
      node.tag ||
      typeof node.value !== "string" ||
      (node.value !== id && node.value !== action)
    )
      continue;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = node.range[0] + quote;
    if (text.slice(start, node.range[1] - quote) !== node.value) continue;
    const { line, col } = lines.linePos(start);
    if (node.value === id) excluded.add(line - 1 + ":" + (col - 1));
    else
      calls.push(
        match(line - 1, sources[line - 1], col - 1, node.value.length),
      );
  }
  const mentions = referenceMatches(text, id, budget + excluded.size).filter(
    (hit) => !excluded.has(hit.line + ":" + hit.start),
  );
  return [...mentions, ...calls]
    .sort((a, b) => a.line - b.line || a.start - b.start)
    .slice(0, budget);
}

export function searchFiles(
  saved: { files: SearchFile[]; truncated: boolean },
  open: SearchFile[],
  query: string,
  mode: SearchMode,
  limit = 500,
  scriptAction?: string | null,
): SearchResults {
  const files = overlayFiles(saved.files, open);
  let truncated = saved.truncated;
  const hits: SearchResults["hits"] = [];
  let remaining = limit;
  for (const file of files) {
    const budget = remaining + 1;
    const matches =
      mode !== "reference"
        ? textMatches(file.text, query, budget)
        : scriptAction !== undefined &&
            scriptAction !== query &&
            query.startsWith("script.")
          ? scriptMatches(file, query, scriptAction, budget)
          : referenceMatches(file.text, query, budget);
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
      if (!remaining) return { hits, truncated: true, limited: true };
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
  const called = "script." + key;
  const action =
    ref.kind !== "script" ? undefined : directScript(called) ? called : null;
  const saved = await savedUses(remote, query, action);
  saved.files = saved.files.filter(
    (file) => file.key !== key || file.ref.kind !== ref.kind,
  );
  const result = searchFiles(saved, [], query, mode, 500, action);
  const ids = [...new Set(result.hits.map((hit) => hit.file.ref.id))];
  const detail = ids.length
    ? t(
        "Possible references in saved YAML: {0}.",
        [
          ids.slice(0, 3).join(", "),
          ids.length > 3 && t("and {0} more", ids.length - 3),
        ]
          .filter(Boolean)
          .join(" "),
      )
    : result.truncated
      ? t("Nothing found in the part of the saved YAML that Spook could read.")
      : t("No literal references found in the saved YAML checked.");
  return {
    query,
    result,
    detail:
      detail +
      (result.truncated && ids.length ? t(" Results are partial.") : "") +
      t(" Dynamic references and unmanaged files may be missed."),
  };
}
