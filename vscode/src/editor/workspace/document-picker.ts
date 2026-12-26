import type { Remote } from "../../connection/session.ts";
import { compareText, t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { mapping, mappings } from "../../protocol/values.ts";
import { documentItems } from "../drafts/api.ts";
import { canCreate } from "../drafts/create.ts";
import type { DocumentKind, DocumentRef } from "../drafts/draft.ts";
import { kindCodicons, kindNames } from "../drafts/kinds.ts";
import { SpookTooOld } from "../too-old.ts";
import { type Activity, activityWord, runsReported } from "./activity.ts";
import { documentCategories } from "./document-categories.ts";
import { documentIcon } from "./icons/document-icon.ts";
import {
  type DashboardSource,
  dashboardSources,
  documentOwnership,
  type Ownership,
} from "./ownership.ts";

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
  const editable = can(remote, `${kind}.save`);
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

// The key an automation, a script or a scene has in YAML.
export function yamlKey({ kind, ownership, traceKey }: CatalogDocument) {
  if (kind === "script") return ownership?.scriptKey;
  return kind === "scene" ? ownership?.sceneKey : traceKey;
}

// The rows Home Assistant answered with, or nothing when it did not.
function answeredRows(result: PromiseSettledResult<unknown>) {
  return result.status === "fulfilled" && Array.isArray(result.value)
    ? mappings(result.value)
    : undefined;
}

function answered<T>(result: PromiseSettledResult<T>) {
  return result.status === "fulfilled" ? result.value : undefined;
}

type Row = Record<string, unknown>;

function entityDocuments(
  kind: DocumentKind,
  rows: Row[],
  owners: ReadonlyMap<string, Ownership> | undefined,
): CatalogDocument[] {
  const states = new Map(rows.map((row) => [row.entity_id, row]));
  return documentItems(rows, kind).map(({ label, description: id }) => {
    const { state, attributes } = states.get(id) ?? {};
    const { icon, id: key } = mapping(attributes) ? attributes : {};
    return {
      kind,
      id,
      label,
      ownership: owners?.get(id),
      state: typeof state === "string" ? state : undefined,
      runs: runsReported(attributes),
      icon: documentIcon(kind, state, icon),
      ...(typeof icon === "string" && { configuredIcon: icon }),
      traceKey:
        kind === "automation" && typeof key === "string" && key.trim()
          ? key
          : undefined,
    };
  });
}

function dashboardDocuments(
  rows: Row[],
  sourceOf: (path: string) => DashboardSource | undefined,
): CatalogDocument[] {
  const kind = "dashboard";
  const inFiles = documentItems(rows, kind, "yaml").map(
    ({ label, description: id }) =>
      ({
        kind,
        id,
        label,
        state: undefined,
        icon: documentIcon(kind, undefined),
        ownership: { source: "file" },
      }) as const,
  );

  const icons = new Map(
    rows
      .filter(({ mode }) => mode === "storage")
      .map(({ url_path: path, icon }) => [path, icon]),
  );
  const stored = documentItems(rows, kind).map(
    ({ label, description: id }): CatalogDocument => {
      const icon = icons.get(id);
      const dashboardSource = sourceOf(id);
      const managed =
        dashboardSource !== "generated" && dashboardSource !== "unverified";
      return {
        kind,
        id,
        label,
        dashboardSource,
        ownership: managed ? { source: "managed" } : undefined,
        state: undefined,
        icon: documentIcon(kind, undefined, icon),
        ...(typeof icon === "string" && { configuredIcon: icon }),
      };
    },
  );
  return [...inFiles, ...stored];
}

export async function documentCatalog(
  remote: Remote,
  only?: DocumentKind,
  inspectScenes = false,
) {
  const { client } = remote;
  const kinds = (Object.keys(kindNames) as DocumentKind[]).filter(
    (kind) => (!only || kind === only) && can({ client }, `${kind}.open`),
  );
  if (!kinds.length) throw new SpookTooOld(remote, "open");

  const wantEntities = kinds.some((kind) => kind !== "dashboard");
  const wantDashboards = kinds.includes("dashboard");
  const verify = wantDashboards && can({ client }, "dashboard.sources");
  const answers = await Promise.allSettled([
    wantEntities ? client.request("get_states") : [],
    wantDashboards ? client.request("lovelace/dashboards/list") : [],
    wantEntities ? documentOwnership(remote) : new Map<string, Ownership>(),
    verify ? dashboardSources(remote) : undefined,
  ]);
  const states = answeredRows(answers[0]);
  const dashboards = answeredRows(answers[1]);
  const owners = answered(answers[2]);
  const sources = answered(answers[3]);

  // An older Spook cannot open scenes. Looking at what they do still works.
  if (
    inspectScenes &&
    !only &&
    wantEntities &&
    states &&
    !kinds.includes("scene")
  )
    kinds.push("scene");

  const documents: CatalogDocument[] = [];
  const missing: DocumentKind[] = [];
  for (const kind of kinds) {
    const rows = kind === "dashboard" ? dashboards : states;
    if (!rows) missing.push(kind);
    else if (kind === "dashboard")
      documents.push(
        ...dashboardDocuments(rows, (path) =>
          verify ? (sources?.get(path) ?? "unverified") : undefined,
        ),
      );
    else {
      const found = entityDocuments(kind, rows, owners);
      documents.push(
        ...(kind === "scene" && !inspectScenes
          ? found.filter(({ ownership }) => ownership)
          : found),
      );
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
    const { kind, id, label, state, runs, ownership, dashboardSource } = doc;
    items.push({
      label: `$(${kindCodicons[kind]}) ${label}`,
      description: [
        t(kindNames[kind]),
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
      file: ownership?.source === "file" ? { key: yamlKey(doc) } : undefined,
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
