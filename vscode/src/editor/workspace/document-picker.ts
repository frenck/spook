import { documentOwnership, type Ownership } from "./ownership.ts";
import { documentIcon } from "./icons/document-icon.ts";
import { documentCategories } from "./document-categories.ts";
import type { Remote } from "../../connection/session.ts";
import { documentItems } from "../drafts/api.ts";
import { canCreate } from "../drafts/create.ts";
import type { DocumentKind, DocumentRef } from "../drafts/draft.ts";

const names = {
  automation: "Automation",
  script: "Script",
  dashboard: "Dashboard",
};
const icons = {
  automation: "zap",
  script: "file-code",
  dashboard: "dashboard",
};

function status(kind: DocumentKind, state: unknown) {
  if (state === "unavailable") return "Unavailable";
  if (state === "on") return kind === "script" ? "Running" : "Enabled";
  if (state === "off") return kind === "script" ? "Idle" : "Disabled";
  return undefined;
}

export type DocumentChoice = {
  label: string;
  description: string;
  documentKind: DocumentKind;
  id?: string;
  detail?: string;
  file?: { key?: string };
};

export type CatalogDocument = {
  kind: DocumentKind;
  id: string;
  label: string;
  state: ReturnType<typeof status>;
  icon: string;
  ownership?: Ownership;
  traceKey?: string;
};

export async function documentCatalog(remote: Remote, only?: DocumentKind) {
  const { client } = remote;
  const kinds = (Object.keys(names) as DocumentKind[]).filter(
    (kind) =>
      (!only || kind === only) &&
      client.result.capabilities.includes(kind + ".open"),
  );
  if (!kinds.length)
    throw new Error(
      "Update Spook in Home Assistant and reconnect to open documents.",
    );
  const wantEntities = kinds.some((kind) => kind !== "dashboard");
  const wantDashboards = kinds.includes("dashboard");
  const [states, dashboards, owners] = await Promise.allSettled([
    wantEntities ? client.request("get_states") : [],
    wantDashboards ? client.request("lovelace/dashboards/list") : [],
    wantEntities ? documentOwnership(remote) : new Map<string, Ownership>(),
  ]);
  const documents: CatalogDocument[] = [];
  const missing: string[] = [];
  const values = new Map<
    string,
    { state?: unknown; icon?: unknown; traceKey?: unknown }
  >();
  if (states.status === "fulfilled" && Array.isArray(states.value))
    for (const entry of states.value) {
      if (
        typeof entry?.entity_id === "string" &&
        /^(automation|script)\./.test(entry.entity_id)
      )
        values.set(entry.entity_id, {
          state: entry.state,
          icon: entry.attributes?.icon,
          traceKey: entry.attributes?.id,
        });
    }
  const dashboardIcons = new Map<string, unknown>();
  if (dashboards.status === "fulfilled" && Array.isArray(dashboards.value))
    for (const dashboard of dashboards.value) {
      if (
        typeof dashboard?.url_path === "string" &&
        dashboard.mode === "storage"
      )
        dashboardIcons.set(dashboard.url_path, dashboard.icon);
    }
  for (const kind of kinds) {
    const source = kind === "dashboard" ? dashboards : states;
    if (source.status === "rejected" || !Array.isArray(source.value)) {
      missing.push(names[kind].toLowerCase() + "s");
      continue;
    }
    if (kind === "dashboard") {
      for (const { label, description: id } of documentItems(
        source.value,
        kind,
        "yaml",
      )) {
        documents.push({
          kind,
          id,
          label,
          state: undefined,
          icon: documentIcon(kind, undefined, undefined),
          ownership: { source: "file" },
        });
      }
    }
    for (const { label, description: id } of documentItems(
      source.value,
      kind,
    )) {
      const entry =
        kind === "dashboard"
          ? { icon: dashboardIcons.get(id) }
          : values.get(id);
      const key = entry?.traceKey;
      documents.push({
        kind,
        id,
        label,
        ownership:
          kind === "dashboard"
            ? { source: "managed" }
            : owners.status === "fulfilled"
              ? owners.value.get(id)
              : undefined,
        state: status(kind, entry?.state),
        icon: documentIcon(kind, entry?.state, entry?.icon),
        traceKey:
          kind === "automation" && typeof key === "string" && key.trim()
            ? key
            : undefined,
      });
    }
  }
  documents.sort(
    (a, b) =>
      a.label.localeCompare(b.label) ||
      a.kind.localeCompare(b.kind) ||
      a.id.localeCompare(b.id),
  );
  return { kinds, documents, missing };
}

export async function documentChoices(
  remote: Remote,
  only?: DocumentKind,
  recent: readonly DocumentRef[] = [],
  pins: readonly DocumentRef[] = [],
) {
  const [{ kinds, documents, missing }, categories] = await Promise.all([
    documentCatalog(remote, only),
    documentCategories(remote, only),
  ]);
  // Pins and recent references only affect order. Labels, availability and status
  // always come from the connected home's current catalog.
  const remaining = new Map(
    documents.map((doc) => [doc.kind + ":" + doc.id, doc]),
  );
  const items: DocumentChoice[] = [];
  function add(
    { kind, id, label, state, ownership, traceKey }: CatalogDocument,
    badge?: string,
  ) {
    items.push({
      label: `$(${icons[kind]}) ${label}`,
      description: [names[kind], categories.get(id)?.name, id, state, badge]
        .filter(Boolean)
        .join(" · "),
      detail: ownership
        ? [
            ownership.source === "file"
              ? "YAML file · Open in linked configuration"
              : remote.client.result.capabilities.includes(kind + ".save")
                ? "Managed · Editable"
                : "Managed · Read only",
            ownership.labels?.length &&
              "Labels · " + ownership.labels.join(", "),
            ownership.blueprint && "Blueprint · " + ownership.blueprint,
          ]
            .filter(Boolean)
            .join(" · ")
        : undefined,
      file:
        ownership?.source === "file"
          ? { key: kind === "script" ? ownership.scriptKey : traceKey }
          : undefined,
      documentKind: kind,
      id,
    });
  }
  function promote(refs: readonly DocumentRef[], pinned: boolean) {
    for (const ref of refs) {
      const key = ref.kind + ":" + ref.id;
      const doc = remaining.get(key);
      if (!doc || (pinned && doc.ownership?.source === "file")) continue;
      add(doc, pinned ? "$(pinned) Pinned" : "$(history) Recent");
      remaining.delete(key);
    }
  }
  promote(pins, true);
  promote(recent, false);
  for (const doc of remaining.values()) add(doc);
  for (const kind of kinds) {
    if (canCreate(remote, kind))
      items.push({
        label: `$(add) New ${names[kind]}…`,
        description: "",
        documentKind: kind,
      });
  }
  return { items, missing };
}
