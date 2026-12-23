import { compareText, t } from "../../i18n.ts";
import { commands, window, type ExtensionContext, type Uri } from "vscode";
import { displayName, homeHost, studioHome } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentRef, Draft, ManagedDocument } from "../drafts/draft.ts";
import type { ExplorerFile } from "./explorer-model.ts";
import { registryChangeError, registryTarget } from "./registry-change.ts";

type Category = { id: string; name: string };
type Choice = { label: string; category: Category | null };

function category(value: unknown): value is Category {
  return (
    mapping(value) &&
    typeof value.id === "string" &&
    /^[a-zA-Z0-9_-]+$/.test(value.id) &&
    typeof value.name === "string" &&
    !!value.name.trim() &&
    !/\p{Cc}/u.test(value.name)
  );
}

function options(value: unknown, id: string) {
  if (
    !mapping(value) ||
    value.entity_id !== id ||
    typeof value.key !== "string" ||
    !value.key ||
    typeof value.registry_id !== "string" ||
    !value.registry_id ||
    typeof value.revision !== "string" ||
    !value.revision ||
    !Array.isArray(value.categories) ||
    !value.categories.every(category) ||
    new Set(value.categories.map((item) => item.id)).size !==
      value.categories.length ||
    (value.current !== null && !category(value.current))
  )
    return;
  const { key, registry_id, revision, current, categories } = value;
  if (
    current &&
    !categories.some(
      (item) => item.id === current.id && item.name === current.name,
    )
  )
    return;
  return { entity_id: id, key, registry_id, revision, current, categories };
}

// The home view shows a name without hidden characters. Compare it that way,
// and go on with the name as Home Assistant saved it.
function findFolder(categories: Category[], folder: Category) {
  const shown = displayName(folder.name, "");
  return categories.find(
    (item) => item.id === folder.id && displayName(item.name, "") === shown,
  );
}

function choices(categories: Category[], current: Category | null) {
  const items: Choice[] = categories
    .filter((item) => item.id !== current?.id)
    .sort((a, b) => compareText(a.name, b.name))
    .map((item) => ({
      label: "$(tag) " + displayName(item.name, item.id),
      category: { id: item.id, name: item.name },
    }));
  if (current)
    items.push({
      label: "$(circle-slash) " + t("Remove category"),
      category: null,
    });
  return items;
}

async function applyCategory(
  remote: Remote,
  expected: Omit<NonNullable<ReturnType<typeof options>>, "categories">,
  selected: Category | null,
  address: string,
) {
  const id = expected.entity_id;
  const unconfirmed = new Error(
    t(
      "Could not confirm the category of {0} on {1}. Refresh the home view before trying again.",
      id,
      address,
    ),
  );
  let result: unknown;
  try {
    result = await remote.client.request("spook/editor/change_category", {
      ...expected,
      category: selected,
    });
  } catch (error) {
    throw registryChangeError(
      error,
      t(
        "The document or categories changed in Home Assistant. Refresh and choose again.",
      ),
      unconfirmed,
    );
  }
  if (
    !mapping(result) ||
    result.entity_id !== id ||
    (selected
      ? !category(result.category) ||
        result.category.id !== selected.id ||
        result.category.name !== selected.name
      : result.category !== null)
  )
    throw unconfirmed;
}

// The document is already saved. A missing reply must never retry creation
// or overwrite an assignment made while the registry entry was appearing.
export async function assignCreatedCategory(
  remote: Remote,
  ref: DocumentRef,
  item: ManagedDocument,
  destination: Category,
  current: () => boolean,
): Promise<boolean> {
  const { id, kind } = ref;
  const { key, revision } = item;
  if (
    kind === "dashboard" ||
    !id.startsWith(kind + ".") ||
    !category(destination) ||
    !current() ||
    !remote.client.result.capabilities?.includes("editor.change_category")
  )
    return false;

  try {
    const value = await remote.client.request("spook/editor/category_options", {
      entity_id: id,
    });
    const available = options(value, id);
    if (
      !current() ||
      !available ||
      available.key !== key ||
      available.revision !== revision
    )
      return false;
    const { categories, ...expected } = available;
    const selected = findFolder(categories, destination);
    if (!selected) return false;
    if (expected.current) return expected.current.id === selected.id;
    await applyCategory(remote, expected, selected, remote.home);
    return current();
  } catch {
    return false;
  }
}

export function registerCategoryChange(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
) {
  async function change(
    source?: ExplorerFile | Uri,
    destination?: Category | null,
  ) {
    const remote = current();
    if (
      !remote ||
      !remote.client.result.capabilities.includes("editor.change_category")
    ) {
      void window.showInformationMessage(
        t(
          "Connect to a home with a version of Spook that supports category changes.",
        ),
      );
      return;
    }
    const target = registryTarget(source, remote, lookup);
    if (!target) return;
    const { node, uri, draft, ref } = target;
    const id = ref.id;
    const here = () =>
      current() === remote &&
      (node
        ? node.ref.id === id
        : uri && lookup(uri) === draft && draft?.ref.id === id);
    const value = await remote.client.request("spook/editor/category_options", {
      entity_id: id,
    });
    if (!here()) return;
    const available = options(value, id);
    if (!available || !target.matches(available))
      throw new Error(
        t(
          "This document has changed. Refresh the home view or reload the document before changing its category.",
        ),
      );
    const { categories, ...expected } = available;
    const nameOf = (item: Category | null) =>
      item ? displayName(item.name, item.id) : t("No category");
    const host = homeHost(remote.home);
    const address = remote.home === studioHome ? host : remote.home;
    // A drop can miss its folder. A choice from the list needs no second one.
    const dropped = destination !== undefined;
    if (destination === undefined) {
      const items = choices(categories, expected.current);
      if (!items.length) {
        const folder = ref.kind === "automation" ? "Automations" : "Scripts";
        void window.showInformationMessage(
          t(
            "No {0} categories exist on {1}. Right-click {2} in the home view and choose New Folder.",
            t(ref.kind),
            host,
            t(folder),
          ),
        );
        return;
      }
      const picked = await window.showQuickPick(items, {
        title: `${t("Change category")} · ${id} · ${host}`,
        placeHolder: expected.current
          ? t("Current category · {0}", nameOf(expected.current))
          : t("Choose a category"),
      });
      if (!picked || !here()) return;
      destination = picked.category;
    }
    // A folder may have been renamed or removed since the tree was drawn.
    const selected =
      destination === null ? null : findFolder(categories, destination);
    if (selected === undefined)
      throw new Error(
        t(
          "This folder changed in Home Assistant. Refresh the home view and try again.",
        ),
      );
    if (selected?.id === expected.current?.id) return;
    if (dropped) {
      const answer = await window.showWarningMessage(
        t("Change the category of {0} on {1}?", id, remote.name),
        {
          modal: true,
          detail: `${address}\n${nameOf(expected.current)} → ${nameOf(selected)}\n${t("Only the Home Assistant category will change.")}`,
        },
        t(selected ? "Change Category" : "Remove Category"),
      );
      if (!answer || !here()) return;
    }
    await applyCategory(remote, expected, selected, address);
    if (here())
      window.setStatusBarMessage(
        "$(check) " + t("Updated category for {0}", id) + " · " + host,
        3500,
      );
  }

  async function run(
    source?: ExplorerFile | Uri,
    destination?: Category | null,
  ) {
    try {
      await change(source, destination);
    } catch (error) {
      void window.showErrorMessage(
        error instanceof Error
          ? error.message
          : t("Could not change this category."),
      );
    }
  }

  context.subscriptions.push(
    commands.registerCommand(
      "spook.changeCategory",
      (source?: ExplorerFile | Uri) => run(source),
    ),
  );
  return (file: ExplorerFile, destination: Category | null) =>
    run(file, destination);
}
