import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { mapping } from "../../protocol/values.ts";
import { renderOnce } from "../templates/render.ts";
import { SpookTooOld } from "../too-old.ts";
import type { DocumentKind, ManagedDocument } from "./draft.ts";

type Config = ManagedDocument["config"];

function plain(name: string) {
  return name.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "");
}

export function dashboardPath(name: string) {
  const slug = plain(name)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  // A title can be nothing but an emoji.
  if (!slug) return "new-dashboard";
  return slug.includes("-") ? slug : "dashboard-" + slug;
}

// How long the person waits for a suggestion, before the next question comes
// without the help of their home.
const suggestsWithin = 3000;

// The letters of most languages are not in a path. Home Assistant can write
// them in a to z, the way it does for the ID of an entity.
async function spelledOut({ client }: Remote, name: string) {
  if (!/[^\p{ASCII}\P{L}]/u.test(plain(name))) return;
  const output = await renderOnce(
    client,
    "{{ title | slugify('-') }}",
    suggestsWithin,
    undefined,
    { title: name },
  );
  if (!("result" in output)) return;
  const slug = String(output.result);
  // This is what it makes of a title it cannot write at all.
  if (slug !== "unknown" && /^[a-z0-9-]+$/.test(slug)) return slug;
}

// Every page of the home has a path, and a dashboard cannot take one of them.
async function takenPaths({ client }: Remote) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), suggestsWithin);
  });
  const panels = await Promise.race([
    client.request("get_panels").catch(() => undefined),
    late,
  ]);
  clearTimeout(timer);
  return new Set(mapping(panels) ? Object.keys(panels) : []);
}

// The path to start with for a dashboard with this title. Without an answer of
// the home it is what the title itself gives.
export async function suggestedPath(remote: Remote, name: string) {
  const [spelled, taken] = await Promise.all([
    spelledOut(remote, name),
    takenPaths(remote),
  ]);
  const path = dashboardPath(spelled ?? name);
  let free = path;
  for (let number = 2; taken.has(free); number++) free = `${path}-${number}`;
  return free;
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
  return (["open", "create", "save"] as const).every((action) =>
    can(remote, `${kind}.${action}`),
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
