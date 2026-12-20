import { homeHost } from "../../connection/home.ts";
import { isMap, isScalar, parseDocument } from "yaml";
import type { Remote } from "../../connection/session.ts";
import {
  parseDraft,
  type Draft,
  type EditorAPI,
  type ManagedDocument,
} from "./draft.ts";

// Change only the root alias so a rename preserves comments and nested aliases.
export function renameAlias(text: string, name: string) {
  const root = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
  }).contents;
  if (!isMap(root)) throw new Error("Expected an automation or script.");
  const alias = root.get("alias", true);
  const quoted = JSON.stringify(name);
  if (!root.has("alias") && !root.flow && root.range)
    return {
      start: root.range[0],
      end: root.range[0],
      text: `alias: ${quoted}\n`,
    };
  if (!isScalar(alias) || !alias.range)
    throw new Error(
      "Edit the top-level alias in the YAML to rename this item.",
    );
  const [start, end] = alias.range;
  const replacement =
    quoted + (text.slice(start, end).endsWith("\n") ? "\n" : "");
  const next = text.slice(0, start) + replacement + text.slice(end);
  if (parseDraft(next).alias !== name)
    throw new Error("Could not rename this alias safely.");
  return { start, end, text: replacement };
}

export function requireSaved(
  remote: Remote | undefined,
  draft: Draft,
  action: "rename" | "delete",
) {
  if (!remote || remote.home !== draft.home)
    throw new Error(
      `Connect to ${homeHost(draft.home)} to ${action} this ${draft.kind}.`,
    );
  if (draft.snapshot)
    throw new Error(
      `Save or reload your local draft before you ${action} this ${draft.kind}.`,
    );
  const capability =
    action === "rename" && draft.kind !== "dashboard" ? "save" : action;
  if (
    !remote.client.result.capabilities.includes(`${draft.kind}.${capability}`)
  )
    throw new Error(
      `Update Spook and reconnect to ${action} this ${draft.kind}.`,
    );
  return remote;
}

export async function savedName(api: EditorAPI, remote: Remote, draft: Draft) {
  const saved = await draft.remote(api);
  if (saved.revision !== draft.revision)
    throw Object.assign(
      new Error(
        "This item changed in Home Assistant. Reload it before continuing.",
      ),
      { code: "conflict" },
    );
  if (draft.kind !== "dashboard")
    return typeof saved.config.alias === "string"
      ? saved.config.alias
      : draft.ref.id;
  const list = await remote.client.request<unknown>("lovelace/dashboards/list");
  const match =
    Array.isArray(list) &&
    list.find(
      (item) => item?.url_path === draft.key && item.mode === "storage",
    );
  if (!match) throw new Error("Dashboard no longer available.");
  return typeof match.title === "string" ? match.title : draft.ref.id;
}

export async function renameDashboard(
  remote: Remote,
  draft: Draft,
  title: string,
) {
  requireSaved(remote, draft, "rename");
  if (draft.kind !== "dashboard") throw new Error("Select a dashboard.");
  const item = await remote.client.request<ManagedDocument>(
    "spook/editor/rename_dashboard",
    { key: draft.key, revision: draft.revision, title },
  );
  if (item.key !== draft.key)
    throw new Error(
      "Check the dashboard title in Home Assistant before trying again.",
    );
  draft.revision = item.revision;
}

export function deleteDocument(remote: Remote, draft: Draft) {
  requireSaved(remote, draft, "delete");
  return remote.client.request<{
    deleted: true;
    loaded: boolean;
    load_error: string | null;
  }>(`spook/editor/delete_${draft.kind}`, {
    key: draft.key,
    revision: draft.revision,
  });
}
