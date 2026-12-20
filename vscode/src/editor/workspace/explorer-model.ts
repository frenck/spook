import type { Remote } from "../../connection/session.ts";
import type { DocumentCategories } from "./document-categories.ts";
import type { DocumentKind, DocumentRef } from "../drafts/draft.ts";
import { documentCatalog, type CatalogDocument } from "./document-picker.ts";

const folders = {
  automation: "Automations",
  script: "Scripts",
  dashboard: "Dashboards",
};

export type ExplorerFile = {
  remote: Remote;
  ref: DocumentRef;
  label: string;
  filename: string;
  icon: string;
  fallback: string;
  traceKey?: string;
  status?: string;
  generated?: boolean;
  labels?: string[];
  labelGroup?: string;
};

export function documentFilename({ kind, id }: DocumentRef) {
  const name =
    kind === "dashboard" ? "dashboard." + id : id.replace(/^automation\./, "");
  return name + ".yaml";
}

function file(
  remote: Remote,
  {
    kind,
    id,
    label,
    state,
    icon,
    traceKey,
    ownership,
    dashboardSource,
  }: CatalogDocument,
): ExplorerFile {
  const fallback =
    state === "Unavailable"
      ? "warning"
      : kind === "dashboard"
        ? "dashboard"
        : kind === "automation"
          ? state === "Disabled"
            ? "circle-slash"
            : "zap"
          : state === "Running"
            ? "play-circle"
            : "file-code";
  return {
    remote,
    ref: { kind, id },
    label,
    filename: documentFilename({ kind, id }),
    icon,
    fallback,
    traceKey,
    ...(dashboardSource === "generated" && { generated: true }),
    status:
      dashboardSource === "generated"
        ? "Generated · View in Home Assistant"
        : dashboardSource === "strategy"
          ? "Stored strategy · Generated views"
          : dashboardSource === "unverified"
            ? "Dashboard source unverified"
            : state,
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
) {
  const [{ kinds, documents, missing }, categories, registry] =
    await Promise.all([
      documentCatalog(remote, only),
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
    if (kind !== "dashboard")
      for (const category of registry?.[kind] ?? []) groupFor(category);
    const children: ExplorerFile[] = [];
    const files = documents.filter(
      (doc) => doc.kind === kind && doc.ownership?.source !== "file",
    );
    for (const doc of files) {
      const entry = file(remote, doc);
      const category = kind !== "dashboard" && categories?.get(doc.id);
      if (!category) {
        children.push(entry);
        continue;
      }
      groupFor(category).children.push(entry);
    }
    return {
      remote,
      kind,
      label: folders[kind],
      unavailable: missing.includes(kind + "s"),
      count: files.length,
      categories: [...groups.values()].sort(
        (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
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
      if (!file.generated) available.set(key(file.ref), file);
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

type State = {
  state?: unknown;
  attributes?: { friendly_name?: unknown; icon?: unknown };
};
export function affectsExplorer(event: unknown) {
  const data = (
    event as {
      data?: { entity_id?: unknown; old_state?: State; new_state?: State };
    }
  )?.data;
  if (
    typeof data?.entity_id !== "string" ||
    !/^(automation|script)\./.test(data.entity_id)
  )
    return false;
  const { old_state: before, new_state: after } = data;
  return (
    !before ||
    !after ||
    before.state !== after.state ||
    before.attributes?.icon !== after.attributes?.icon ||
    before.attributes?.friendly_name !== after.attributes?.friendly_name
  );
}
