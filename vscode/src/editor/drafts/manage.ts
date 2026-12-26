import { isMap, isScalar } from "yaml";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Capability } from "../../protocol/capabilities.ts";
import { CodedError, mappings } from "../../protocol/values.ts";
import { requireSpook } from "../too-old.ts";
import { lineStart } from "../yaml/lines.ts";
import { parseYaml } from "../yaml/parse.ts";
import {
  type Draft,
  type EditorAPI,
  type ManagedDocument,
  parseDraft,
} from "./draft.ts";
import { nameField } from "./kinds.ts";

// Change only the root alias so a rename preserves comments and nested aliases.
export function renameAlias(text: string, name: string, field = "alias") {
  const root = parseYaml(text).contents;
  if (!isMap(root))
    throw new Error(t("Expected an automation, script or scene."));
  const alias = root.get(field, true);
  const quoted = JSON.stringify(name);
  if (!root.has(field) && !root.flow && root.range) {
    const [start] = root.range;
    // The first key may be indented. Give it the same indentation again.
    const indent = text.slice(lineStart(text, start), start);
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
        homeName(draft.home),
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
  let capability: Capability = `${draft.kind}.delete`;
  if (action === "rename")
    capability =
      draft.kind === "dashboard" ? "dashboard.rename" : `${draft.kind}.save`;
  requireSpook(remote, capability, action);
  return remote;
}

export async function savedName(api: EditorAPI, remote: Remote, draft: Draft) {
  const saved = await draft.remote(api);
  if (saved.revision !== draft.revision)
    throw new CodedError(
      "conflict",
      t("This item changed in Home Assistant. Reload it before continuing."),
    );
  // The configuration of a dashboard can have another title than its list has.
  const named =
    draft.kind === "dashboard"
      ? await storedDashboard(remote, draft.key)
      : saved.config;
  const name = named[nameField(draft.kind)];
  return typeof name === "string" ? name : draft.ref.id;
}

// The title and the icon of a dashboard are only in the list of them.
export async function storedDashboard(remote: Remote, key: string) {
  const list = await remote.client.request<unknown>("lovelace/dashboards/list");
  const found = mappings(list).find(
    (item) => item.url_path === key && item.mode === "storage",
  );
  if (!found) throw new Error(t("Dashboard no longer available."));
  return found;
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
