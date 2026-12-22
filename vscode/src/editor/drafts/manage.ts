import { t } from "../../i18n.ts";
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
export function renameAlias(
  text: string,
  name: string,
  field: "name" | "alias" = "alias",
) {
  const root = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
  }).contents;
  if (!isMap(root))
    throw new Error(t("Expected an automation, script or scene."));
  const alias = root.get(field, true);
  const quoted = JSON.stringify(name);
  if (!root.has(field) && !root.flow && root.range) {
    const [start] = root.range;
    // The first key may be indented. Give it the same indentation again.
    const indent = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
    const inserted =
      `${field}: ${quoted}\n` + (/^ +$/.test(indent) ? indent : "");
    const next = text.slice(0, start) + inserted + text.slice(start);
    if (parseDraft(next)[field] !== name)
      throw new Error(t("Could not rename this item safely."));
    return { start, end: start, text: inserted };
  }
  if (!isScalar(alias) || !alias.range)
    throw new Error(
      t("Edit the top-level {0} in the YAML to rename this item.", field),
    );
  const [start, end] = alias.range;
  const replacement =
    quoted + (text.slice(start, end).endsWith("\n") ? "\n" : "");
  const next = text.slice(0, start) + replacement + text.slice(end);
  if (parseDraft(next)[field] !== name)
    throw new Error(t("Could not rename this item safely."));
  return { start, end, text: replacement };
}

export function requireSaved(
  remote: Remote | undefined,
  draft: Draft,
  action: "rename" | "delete",
) {
  if (!remote || remote.home !== draft.home)
    throw new Error(
      t(
        "Connect to {0} to {1} this {2}.",
        homeHost(draft.home),
        t(action),
        t(draft.kind),
      ),
    );
  if (draft.snapshot)
    throw new Error(
      t(
        "Save or reload your local draft before you {0} this {1}.",
        t(action),
        t(draft.kind),
      ),
    );
  const capability =
    action === "rename" && draft.kind !== "dashboard" ? "save" : action;
  if (
    !remote.client.result.capabilities.includes(`${draft.kind}.${capability}`)
  )
    throw new Error(
      t(
        "Update Spook and reconnect to {0} this {1}.",
        t(action),
        t(draft.kind),
      ),
    );
  return remote;
}

export async function savedName(api: EditorAPI, remote: Remote, draft: Draft) {
  const saved = await draft.remote(api);
  if (saved.revision !== draft.revision)
    throw Object.assign(
      new Error(
        t("This item changed in Home Assistant. Reload it before continuing."),
      ),
      { code: "conflict" },
    );
  if (draft.kind === "scene")
    return typeof saved.config.name === "string"
      ? saved.config.name
      : draft.ref.id;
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
  if (!match) throw new Error(t("Dashboard no longer available."));
  return typeof match.title === "string" ? match.title : draft.ref.id;
}

export async function renameDashboard(
  remote: Remote,
  draft: Draft,
  title: string,
) {
  requireSaved(remote, draft, "rename");
  if (draft.kind !== "dashboard") throw new Error(t("Select a dashboard."));
  const item = await remote.client.request<ManagedDocument>(
    "spook/editor/rename_dashboard",
    { key: draft.key, revision: draft.revision, title },
  );
  if (item.key !== draft.key)
    throw new Error(
      t("Check the dashboard title in Home Assistant before trying again."),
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
