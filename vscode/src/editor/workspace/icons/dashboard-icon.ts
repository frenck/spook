import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import type { Draft, ManagedDocument } from "../../drafts/draft.ts";
import { requireSpook } from "../../too-old.ts";

function requireDashboard(remote: Remote, draft: Draft) {
  if (remote.home !== draft.home)
    throw new Error(
      t("Connect to {0} to change this dashboard icon.", homeName(draft.home)),
    );
  if (
    draft.kind !== "dashboard" ||
    draft.isNew ||
    !draft.key.trim() ||
    draft.ref.id !== draft.key ||
    !draft.revision.trim()
  )
    throw new Error(t("Select a saved dashboard."));
  if (draft.snapshot)
    throw new Error(
      t("Save or reload your local draft before changing the icon."),
    );
  requireSpook(remote, "dashboard.icon", "icon");
}

function conflict() {
  return Object.assign(
    new Error(
      t("This dashboard changed in Home Assistant. Reload it and try again."),
    ),
    { code: "conflict" },
  );
}

function confirmed(item: unknown, key: string): item is ManagedDocument {
  return (
    mapping(item) &&
    item.key === key &&
    item.ownership === "managed" &&
    typeof item.revision === "string" &&
    !!item.revision.trim() &&
    mapping(item.config)
  );
}

export async function readDashboardIcon(
  remote: Remote,
  draft: Draft,
): Promise<string | undefined> {
  requireDashboard(remote, draft);
  const { key, revision } = draft;
  const list = await remote.client.request<unknown>("lovelace/dashboards/list");
  const match =
    Array.isArray(list) &&
    list.find((item) => item?.url_path === key && item.mode === "storage");
  if (!match) throw new Error(t("Dashboard no longer available."));

  // The list has no revision. Check the stored dashboard after reading its icon.
  const saved = await remote.client.request<unknown>(
    "spook/editor/open_dashboard",
    {
      url_path: key,
    },
  );
  requireDashboard(remote, draft);
  if (
    draft.revision !== revision ||
    !confirmed(saved, key) ||
    saved.revision !== revision
  )
    throw conflict();
  return typeof match.icon === "string" && match.icon.trim()
    ? match.icon
    : undefined;
}

export async function changeDashboardIcon(
  remote: Remote,
  draft: Draft,
  icon: string | null,
): Promise<void> {
  requireDashboard(remote, draft);
  const { key, revision } = draft;
  const saved = await remote.client.request<unknown>(
    "spook/editor/dashboard_icon",
    {
      key,
      revision,
      icon,
    },
  );
  if (!confirmed(saved, key))
    throw new Error(
      t("Check the dashboard icon in Home Assistant before trying again."),
    );
  // The icon is there. What somebody typed in the meantime goes on from this
  // revision, because the rest of the dashboard is still the same.
  if (draft.revision === saved.revision) return;
  if (draft.revision !== revision) throw conflict();
  draft.revision = saved.revision;
}
