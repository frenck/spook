import { t } from "../../i18n.ts";
import { SpookTooOld } from "../too-old.ts";
import type { Remote } from "../../connection/session.ts";
import type { DocumentKind, ManagedDocument } from "./draft.ts";

type Config = ManagedDocument["config"];

export function dashboardPath(name: string) {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug.includes("-") ? slug : "dashboard-" + slug;
}

export function newConfig(
  kind: DocumentKind,
  name: string,
  source?: Config,
): Config {
  if (kind === "dashboard")
    return source ?? { views: [{ title: "Home", cards: [] }] };
  if (kind === "scene")
    return source ? { ...source, name } : { name, entities: {} };
  if (source) {
    // A copy must never start listening to the original's triggers on reload.
    return kind === "automation"
      ? { ...source, alias: name, initial_state: false }
      : { ...source, alias: name };
  }
  return kind === "automation"
    ? {
        alias: name,
        description: "",
        triggers: [],
        conditions: [],
        actions: [],
        mode: "single",
      }
    : { alias: name, description: "", sequence: [], mode: "single" };
}

export function canCreate(remote: Remote, kind: DocumentKind) {
  return ["open", "create", "save"].every((action) =>
    remote.client.result.capabilities.includes(`${kind}.${action}`),
  );
}

type CreatedEntity = {
  key: string;
  entity_id: string | null;
  loaded: boolean;
  revision: string;
};

export async function createDocument(
  remote: Remote,
  kind: DocumentKind,
  name: string,
  config: Config,
  path?: string,
) {
  if (!canCreate(remote, kind)) throw new SpookTooOld(remote, "create");
  const client = remote.client;
  const command = "spook/editor/create_" + kind;
  if (kind === "dashboard") {
    if (!path || !/^[a-z0-9_-]+-[a-z0-9_-]+$/.test(path))
      throw new Error(t("Enter a dashboard URL path containing a hyphen."));
    const item = await client.request<ManagedDocument>(command, {
      title: name,
      url_path: path,
      config,
    });
    if (item.key !== path)
      throw new Error(
        t(
          "Check the dashboard list before trying again. Home Assistant returned a different path.",
        ),
      );
    return { ref: { kind, id: path }, item };
  }
  const created = await client.request<CreatedEntity>(command, { config });
  const id = created.entity_id;
  if (!created.loaded || !id)
    throw new Error(
      t(
        "Created “{0}”, but Home Assistant could not confirm it loaded. Check the logs before creating another {1}.",
        name,
        t(kind),
      ),
    );
  // Reopen by the actual registered entity ID. The alias alone cannot identify it.
  const item = await client
    .request<ManagedDocument>("spook/editor/open_" + kind, { entity_id: id })
    .catch(() => undefined);
  if (!item || item.key !== created.key)
    throw new Error(
      t(
        "Created “{0}”, but could not reopen it. Check {1} in Home Assistant.",
        name,
        id,
      ),
    );
  if (item.revision !== created.revision)
    throw new Error(
      t(
        "Created “{0}”, but it changed before opening. Open {1} to review the saved version.",
        name,
        id,
      ),
    );
  return { ref: { kind, id }, item };
}
