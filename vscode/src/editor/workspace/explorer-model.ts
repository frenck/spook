import { documentIcon } from "./icons/document-icon.ts";
import { compareText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { Remote } from "../../connection/session.ts";
import type { DocumentCategories } from "./document-categories.ts";
import type { DocumentKind, DocumentRef } from "../drafts/draft.ts";
import {
  documentCatalog,
  documentStatus,
  type CatalogDocument,
} from "./document-picker.ts";

const folders = {
  automation: "Automations",
  script: "Scripts",
  dashboard: "Dashboards",
  scene: "Scenes",
};

export type ExplorerFile = {
  remote: Remote;
  ref: DocumentRef;
  label: string;
  filename: string;
  icon: string;
  fallback: string;
  configuredIcon?: string;
  traceKey?: string;
  savedKey?: string;
  status?: string;
  generated?: boolean;
  inspect?: boolean;
  sceneFile?: { key?: string };
  labels?: string[];
  labelGroup?: string;
};

export function documentFilename({ kind, id }: DocumentRef) {
  const name =
    kind === "dashboard" ? "dashboard." + id : id.replace(/^automation\./, "");
  return name + ".yaml";
}

function fallbackIcon(kind: DocumentKind, state?: string) {
  return kind === "scene"
    ? "symbol-color"
    : state === "unavailable"
      ? "warning"
      : kind === "dashboard"
        ? "dashboard"
        : kind === "automation"
          ? state === "off"
            ? "circle-slash"
            : "zap"
          : state === "on"
            ? "play-circle"
            : "file-code";
}

export function applyExplorerStates(
  folders: ExplorerFolder[],
  states: Map<string, string>,
) {
  const changed: ExplorerFile[] = [];
  function patch(file: ExplorerFile) {
    const { id, kind } = file.ref;
    const state = states.get(id);
    if (state === undefined) return;
    file.icon = documentIcon(kind, state, file.configuredIcon);
    file.fallback = fallbackIcon(kind, state);
    file.status = documentStatus(kind, state);
    changed.push(file);
  }
  for (const folder of folders) {
    if (folder.kind !== "automation" && folder.kind !== "script") continue;
    folder.children.forEach(patch);
    for (const category of folder.categories) category.children.forEach(patch);
  }
  return changed;
}

function file(
  remote: Remote,
  {
    kind,
    id,
    label,
    state,
    icon,
    configuredIcon,
    traceKey,
    ownership,
    dashboardSource,
  }: CatalogDocument,
): ExplorerFile {
  return {
    remote,
    ref: { kind, id },
    label,
    filename: documentFilename({ kind, id }),
    icon,
    ...(configuredIcon && { configuredIcon }),
    fallback: fallbackIcon(kind, state),
    traceKey,
    ...(ownership?.source === "managed" && {
      savedKey:
        kind === "scene"
          ? ownership.sceneKey
          : kind === "script"
            ? ownership.scriptKey
            : kind === "automation"
              ? traceKey
              : id,
    }),
    ...(kind === "scene" && !ownership && { inspect: true }),
    ...(kind === "scene" &&
      ownership?.source === "file" && {
        sceneFile: { key: ownership.sceneKey },
      }),
    ...(dashboardSource === "generated" && { generated: true }),
    status:
      dashboardSource === "generated"
        ? t("Generated · View in Home Assistant")
        : dashboardSource === "strategy"
          ? t("Stored strategy · Generated views")
          : dashboardSource === "unverified"
            ? t("Dashboard source unverified")
            : documentStatus(kind, state),
    labels: ownership?.labels,
  };
}

export type ExplorerCategory = {
  remote: Remote;
  kind: "category";
  scope: DocumentKind;
  icon?: string;
  id: string;
  label: string;
  children: ExplorerFile[];
};

type Category = { id: string; name: string; icon?: string };

type CategoryFolders = Partial<Record<"automation" | "script", Category[]>>;

export async function explorerFolders(
  remote: Remote,
  assignments?: DocumentCategories | Promise<DocumentCategories>,
  only?: DocumentKind,
  foldersByScope?: CategoryFolders | Promise<CategoryFolders>,
  inspectScenes = false,
) {
  const [{ kinds, documents, missing }, categories, registry] =
    await Promise.all([
      documentCatalog(remote, only, inspectScenes),
      assignments,
      foldersByScope,
    ]);

  return kinds.map((kind) => {
    const groups = new Map<string, ExplorerCategory>();
    function groupFor(category: Category) {
      let group = groups.get(category.id);
      if (!group) {
        group = {
          remote,
          kind: "category",
          scope: kind,
          id: category.id,
          label: category.name,
          ...(category.icon ? { icon: category.icon } : {}),
          children: [],
        };
        groups.set(category.id, group);
      }
      return group;
    }
    if (kind !== "dashboard" && kind !== "scene")
      for (const category of registry?.[kind] ?? []) groupFor(category);
    const children: ExplorerFile[] = [];
    const files = documents.filter(
      (doc) =>
        doc.kind === kind &&
        (kind === "scene" || doc.ownership?.source !== "file"),
    );
    for (const doc of files) {
      const entry = file(remote, doc);
      const category =
        kind !== "dashboard" && kind !== "scene" && categories?.get(doc.id);
      if (!category) {
        children.push(entry);
        continue;
      }
      groupFor(category).children.push(entry);
    }
    return {
      remote,
      kind,
      label: t(folders[kind]),
      unavailable: missing.includes(kind),
      count: files.length,
      categories: [...groups.values()].sort(
        (a, b) => compareText(a.label, b.label) || compareText(a.id, b.id),
      ),
      children,
    };
  });
}

export function affectsCategories(type: string, event: unknown) {
  const data = (
    event as {
      data?: { scope?: unknown; entity_id?: unknown; old_entity_id?: unknown };
    }
  )?.data;
  if (type === "category_registry_updated")
    return data?.scope === "automation" || data?.scope === "script";
  return (
    type === "entity_registry_updated" &&
    [data?.entity_id, data?.old_entity_id].some(
      (id) => typeof id === "string" && /^(automation|script)\./.test(id),
    )
  );
}

export type ExplorerFolder = Awaited<
  ReturnType<typeof explorerFolders>
>[number];

export function pinnedFiles(
  roots: readonly ExplorerFolder[],
  pins: readonly DocumentRef[],
): ExplorerFile[] {
  if (!pins.length) return [];
  const key = ({ kind, id }: DocumentRef) => kind + ":" + id;
  const available = new Map<string, ExplorerFile>();
  function index(files: ExplorerFile[]) {
    for (const file of files)
      if (!file.generated && !file.inspect && !file.sceneFile)
        available.set(key(file.ref), file);
  }
  for (const root of roots) {
    if (root.unavailable) continue;
    index(root.children);
    for (const category of root.categories) index(category.children);
  }
  const result: ExplorerFile[] = [];
  for (const pin of pins) {
    const id = key(pin);
    const file = available.get(id);
    if (!file) continue;
    result.push(file);
    available.delete(id);
  }
  return result;
}

// Keep file objects and the full tree intact for reveal, refresh and clear.
export function filterExplorer(roots: ExplorerFolder[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return roots;

  function matches(file: ExplorerFile, category?: ExplorerCategory) {
    const text = [
      file.label,
      file.ref.id,
      file.filename,
      file.status,
      category?.label,
      category?.id,
      file.labels?.join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  }

  return roots.flatMap((folder) => {
    const children = folder.children.filter((file) => matches(file));
    let count = children.length;
    const categories = folder.categories.flatMap((category) => {
      const files = category.children.filter((file) => matches(file, category));
      count += files.length;
      return files.length ? [{ ...category, children: files }] : [];
    });
    return count || folder.unavailable
      ? [{ ...folder, count, children, categories }]
      : [];
  });
}

const documentDomain = /^(automation|script|scene)\./;

function affectsDocuments(event: unknown, states: Map<string, string>) {
  if (!mapping(event)) return false;
  if (
    mapping(event.a) &&
    Object.keys(event.a).some((id) => documentDomain.test(id))
  )
    return true;
  if (
    Array.isArray(event.r) &&
    event.r.some((id) => typeof id === "string" && documentDomain.test(id))
  )
    return true;
  if (!mapping(event.c)) return false;
  return Object.entries(event.c).some(([id, delta]) => {
    if (!documentDomain.test(id) || !mapping(delta)) return false;
    const added = delta["+"];
    const removed = delta["-"];
    if (mapping(added)) {
      if (!id.startsWith("scene.") && typeof added.s === "string")
        states.set(id, added.s);
      if (mapping(added.a) && ("icon" in added.a || "friendly_name" in added.a))
        return true;
    }
    return (
      mapping(removed) &&
      Array.isArray(removed.a) &&
      (removed.a.includes("icon") || removed.a.includes("friendly_name"))
    );
  });
}

export async function subscribeExplorerStates(
  remote: Remote,
  active: () => boolean,
  refresh: () => void,
  patch: (states: Map<string, string>) => void,
) {
  let initial = true;
  try {
    return await remote.client.subscribe(
      "subscribe_entities",
      { include: { domains: ["automation", "script", "scene"] } },
      (event) => {
        if (!active()) return;
        // Core sends a complete roster first. Opening the view already loads it.
        if (initial) {
          initial = false;
          if (mapping(event) && mapping(event.a)) return;
        }
        const states = new Map<string, string>();
        if (affectsDocuments(event, states)) refresh();
        else if (states.size) patch(states);
      },
    );
  } catch (error) {
    // Older servers can reject the include filter as an invalid command format.
    if (
      !active() ||
      !mapping(error) ||
      (error.code !== "error" &&
        error.code !== "invalid_format" &&
        error.code !== "unknown_command")
    )
      return;
    return remote.client.subscribe(
      "subscribe_events",
      { event_type: "state_changed" },
      (event) => {
        if (active() && affectsExplorer(event, patch)) refresh();
      },
    );
  }
}

type State = {
  state?: unknown;
  attributes?: { friendly_name?: unknown; icon?: unknown };
};
export function affectsExplorer(
  event: unknown,
  patch?: (states: Map<string, string>) => void,
) {
  const data = (
    event as {
      data?: { entity_id?: unknown; old_state?: State; new_state?: State };
    }
  )?.data;
  if (
    typeof data?.entity_id !== "string" ||
    !documentDomain.test(data.entity_id)
  )
    return false;
  const { old_state: before, new_state: after } = data;
  if (
    !before ||
    !after ||
    before.attributes?.icon !== after.attributes?.icon ||
    before.attributes?.friendly_name !== after.attributes?.friendly_name
  )
    return true;
  if (data.entity_id.startsWith("scene.") || before.state === after.state)
    return false;
  if (!patch || typeof after.state !== "string") return true;
  patch(new Map([[data.entity_id, after.state]]));
  return false;
}
