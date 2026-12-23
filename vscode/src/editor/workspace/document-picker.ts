import { compareText, t } from "../../i18n.ts";
import { SpookTooOld } from "../too-old.ts";
import {
  dashboardSources,
  type DashboardSource,
  documentOwnership,
  type Ownership,
} from "./ownership.ts";
import { activityWord, runsReported, type Activity } from "./activity.ts";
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
  scene: "Scene",
};
function newLabel(kind: DocumentKind) {
  switch (kind) {
    case "automation":
      return t("New Automation…");
    case "script":
      return t("New Script…");
    case "scene":
      return t("New Scene…");
    case "dashboard":
      return t("New Dashboard…");
  }
}
const icons = {
  automation: "zap",
  script: "file-code",
  dashboard: "dashboard",
  scene: "symbol-color",
};

export type DocumentChoice = {
  label: string;
  description: string;
  documentKind: DocumentKind;
  id?: string;
  detail?: string;
  generated?: true;
  file?: { key?: string };
};

export type CatalogDocument = {
  kind: DocumentKind;
  id: string;
  label: string;
  state: string | undefined;
  runs?: Activity;
  icon: string;
  configuredIcon?: string;
  ownership?: Ownership;
  dashboardSource?: DashboardSource;
  traceKey?: string;
};

// Older Quick Pick hosts omit the prompt while searching.
function sourceDetail(
  remote: Remote,
  { kind, ownership, dashboardSource }: CatalogDocument,
) {
  if (dashboardSource === "generated")
    return t("Generated · No saved YAML · View in Home Assistant");
  if (dashboardSource === "unverified")
    return t("Dashboard source unverified · Check on open");
  const editable = remote.client.result.capabilities.includes(kind + ".save");
  if (dashboardSource === "strategy")
    return editable
      ? t(
          "Stored strategy · Generated views · Edit settings · Save to Home Assistant · Auto Save stays local",
        )
      : t("Stored strategy · Generated views · Read only");
  if (!ownership) return;
  return [
    ownership.source === "file"
      ? t("YAML file · Requires a linked source · Save writes to file")
      : editable
        ? t("Managed · Save to Home Assistant · Auto Save stays local")
        : t("Managed · Read only"),
    ownership.labels?.length && t("Labels · {0}", ownership.labels.join(", ")),
    ownership.blueprint && t("Blueprint · {0}", ownership.blueprint),
  ]
    .filter(Boolean)
    .join(" · ");
}

export async function documentCatalog(
  remote: Remote,
  only?: DocumentKind,
  inspectScenes = false,
) {
  const { client } = remote;
  const kinds = (Object.keys(names) as DocumentKind[]).filter(
    (kind) =>
      (!only || kind === only) &&
      client.result.capabilities.includes(kind + ".open"),
  );
  if (!kinds.length) throw new SpookTooOld(remote, "open");
  const wantEntities = kinds.some((kind) => kind !== "dashboard");
  const wantDashboards = kinds.includes("dashboard");
  const verify =
    wantDashboards && client.result.capabilities.includes("dashboard.sources");
  const [states, dashboards, owners, sources] = await Promise.allSettled([
    wantEntities ? client.request("get_states") : [],
    wantDashboards ? client.request("lovelace/dashboards/list") : [],
    wantEntities ? documentOwnership(remote) : new Map<string, Ownership>(),
    verify ? dashboardSources(remote) : undefined,
  ]);
  if (
    inspectScenes &&
    !only &&
    wantEntities &&
    states.status === "fulfilled" &&
    Array.isArray(states.value) &&
    !kinds.includes("scene")
  )
    kinds.push("scene");
  const documents: CatalogDocument[] = [];
  const missing: DocumentKind[] = [];
  const values = new Map<
    string,
    { state?: unknown; icon?: unknown; traceKey?: unknown; runs?: Activity }
  >();
  if (states.status === "fulfilled" && Array.isArray(states.value))
    for (const entry of states.value) {
      if (
        typeof entry?.entity_id === "string" &&
        /^(automation|script|scene)\./.test(entry.entity_id)
      )
        values.set(entry.entity_id, {
          state: entry.state,
          icon: entry.attributes?.icon,
          traceKey: entry.attributes?.id,
          runs: runsReported(entry.attributes),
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
      missing.push(kind);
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
      if (
        kind === "scene" &&
        !inspectScenes &&
        (owners.status !== "fulfilled" || !owners.value.has(id))
      )
        continue;
      const key = entry?.traceKey;
      const dashboardSource =
        kind === "dashboard" && verify
          ? (sources.status === "fulfilled" && sources.value?.get(id)) ||
            "unverified"
          : undefined;
      documents.push({
        kind,
        id,
        label,
        dashboardSource,
        ownership:
          kind === "dashboard"
            ? dashboardSource === "generated" ||
              dashboardSource === "unverified"
              ? undefined
              : { source: "managed" }
            : owners.status === "fulfilled"
              ? owners.value.get(id)
              : undefined,
        state: typeof entry?.state === "string" ? entry.state : undefined,
        ...(entry && "runs" in entry && { runs: entry.runs }),
        icon: documentIcon(kind, entry?.state, entry?.icon),
        ...(typeof entry?.icon === "string" && { configuredIcon: entry.icon }),
        traceKey:
          kind === "automation" && typeof key === "string" && key.trim()
            ? key
            : undefined,
      });
    }
  }
  documents.sort(
    (a, b) =>
      compareText(a.label, b.label) ||
      compareText(a.kind, b.kind) ||
      compareText(a.id, b.id),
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
  function add(doc: CatalogDocument, badge?: string) {
    const {
      kind,
      id,
      label,
      state,
      runs,
      ownership,
      traceKey,
      dashboardSource,
    } = doc;
    items.push({
      label: `$(${icons[kind]}) ${label}`,
      description: [
        t(names[kind]),
        categories.get(id)?.name,
        id,
        // The same word as in the sidebar. Being on is nothing to tell.
        activityWord(kind, { state, ...runs }),
        badge,
      ]
        .filter(Boolean)
        .join(" · "),
      ...(dashboardSource === "generated" && { generated: true as const }),
      detail: sourceDetail(remote, doc),
      file:
        ownership?.source === "file"
          ? {
              key:
                kind === "script"
                  ? ownership.scriptKey
                  : kind === "scene"
                    ? ownership.sceneKey
                    : traceKey,
            }
          : undefined,
      documentKind: kind,
      id,
    });
  }
  function promote(refs: readonly DocumentRef[], pinned: boolean) {
    for (const ref of refs) {
      const key = ref.kind + ":" + ref.id;
      const doc = remaining.get(key);
      if (
        !doc ||
        (pinned &&
          (doc.ownership?.source === "file" ||
            doc.dashboardSource === "generated"))
      )
        continue;
      add(
        doc,
        pinned ? "$(pinned) " + t("Pinned") : "$(history) " + t("Recent"),
      );
      remaining.delete(key);
    }
  }
  promote(pins, true);
  promote(recent, false);
  for (const doc of remaining.values()) add(doc);
  for (const kind of kinds) {
    if (canCreate(remote, kind))
      items.push({
        label: "$(add) " + newLabel(kind),
        description: "",
        detail: t(
          "New draft · Save to create in Home Assistant · Auto Save stays local",
        ),
        documentKind: kind,
      });
  }
  return {
    items,
    missing: missing.map((kind) => {
      switch (kind) {
        case "automation":
          return t("automations");
        case "script":
          return t("scripts");
        case "dashboard":
          return t("dashboards");
        case "scene":
          return t("scenes");
      }
    }),
  };
}

// Say which kind there is none of. The whole home being empty is another answer.
export function noneFound(kind: DocumentKind | undefined, home: string) {
  switch (kind) {
    case "automation":
      return t("No automations found in {0}.", home);
    case "script":
      return t("No scripts found in {0}.", home);
    case "scene":
      return t("No scenes found in {0}.", home);
    case "dashboard":
      return t("No dashboards found in {0}.", home);
    default:
      return t("No items found in {0}.", home);
  }
}
