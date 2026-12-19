import { automationCategories } from "./automation-categories.ts";
import type { Remote } from "../../connection/session.ts";
import { documentItems } from "../drafts/api.ts";
import { canCreate } from "../drafts/create.ts";
import type { DocumentKind } from "../drafts/draft.ts";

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
};

export type CatalogDocument = {
  kind: DocumentKind;
  id: string;
  label: string;
  state: ReturnType<typeof status>;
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
  const [states, dashboards] = await Promise.allSettled([
    wantEntities ? client.request("get_states") : [],
    wantDashboards ? client.request("lovelace/dashboards/list") : [],
  ]);
  const documents: CatalogDocument[] = [];
  const missing: string[] = [];
  const values = new Map<string, unknown>();
  if (states.status === "fulfilled" && Array.isArray(states.value))
    for (const entry of states.value) {
      if (
        typeof entry?.entity_id === "string" &&
        /^(automation|script)\./.test(entry.entity_id)
      )
        values.set(entry.entity_id, entry.state);
    }
  for (const kind of kinds) {
    const source = kind === "dashboard" ? dashboards : states;
    if (source.status === "rejected" || !Array.isArray(source.value)) {
      missing.push(names[kind].toLowerCase() + "s");
      continue;
    }
    for (const { label, description: id } of documentItems(
      source.value,
      kind,
    )) {
      const state =
        kind === "dashboard" ? undefined : status(kind, values.get(id));
      documents.push({ kind, id, label, state });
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

export async function documentChoices(remote: Remote, only?: DocumentKind) {
  const [{ kinds, documents, missing }, categories] = await Promise.all([
    documentCatalog(remote, only),
    (!only || only === "automation") &&
    remote.client.result.capabilities.includes("automation.open")
      ? automationCategories(remote)
      : undefined,
  ]);
  const items: DocumentChoice[] = documents.map(
    ({ kind, id, label, state }) => ({
      label: `$(${icons[kind]}) ${label}`,
      description: [names[kind], categories?.get(id)?.name, id, state]
        .filter(Boolean)
        .join(" · "),
      documentKind: kind,
      id,
    }),
  );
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
