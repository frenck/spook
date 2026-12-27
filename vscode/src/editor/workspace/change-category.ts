import { commands, type ExtensionContext, type Uri, window } from "vscode";

import { displayName } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { compareText, t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentRef, Draft, ManagedDocument } from "../drafts/draft.ts";
import { showFailure } from "../open-update.ts";
import type { ExplorerFile } from "./explorer-model.ts";
import {
  changeRegistry,
  registryEntry,
  registryTarget,
} from "./registry-change.ts";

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

function categoryOptions(value: unknown, id: string) {
  const entry = registryEntry(value, id);
  if (!entry || !mapping(value)) return;
  const { current, categories } = value;
  if (
    !Array.isArray(categories) ||
    !categories.every(category) ||
    new Set(categories.map((item) => item.id)).size !== categories.length ||
    (current !== null && !category(current))
  )
    return;
  if (
    current &&
    !categories.some(
      (item) => item.id === current.id && item.name === current.name,
    )
  )
    return;
  return { expected: { ...entry, current }, categories };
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

function applyCategory(
  remote: Remote,
  expected: NonNullable<ReturnType<typeof categoryOptions>>["expected"],
  selected: Category | null,
) {
  return changeRegistry(
    remote,
    "spook/editor/change_category",
    { ...expected, category: selected },
    {
      conflict: t(
        "The item or categories changed in Home Assistant. Refresh and choose again.",
      ),
      unconfirmed: t(
        "Could not confirm the category of {0} on {1}. Refresh Home before trying again.",
        expected.entity_id,
        homeName(remote),
      ),
    },
    (answer) =>
      selected
        ? category(answer.category) &&
          answer.category.id === selected.id &&
          answer.category.name === selected.name
        : answer.category === null,
  );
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
    !can(remote, "editor.change_category")
  )
    return false;

  try {
    const value = await remote.client.request("spook/editor/category_options", {
      entity_id: id,
    });
    const options = categoryOptions(value, id);
    if (
      !current() ||
      !options ||
      options.expected.key !== key ||
      options.expected.revision !== revision
    )
      return false;
    const { expected, categories } = options;
    const selected = findFolder(categories, destination);
    if (!selected) return false;
    if (expected.current) return expected.current.id === selected.id;
    await applyCategory(remote, expected, selected);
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
    const target = registryTarget(
      source,
      current(),
      lookup,
      "editor.change_category",
      "category",
    );
    if (!target) return;
    const { remote, id, kind, node, uri, draft } = target;
    const here = () =>
      current() === remote &&
      (node
        ? node.ref.id === id
        : uri && lookup(uri) === draft && draft?.ref.id === id);
    const value = await remote.client.request("spook/editor/category_options", {
      entity_id: id,
    });
    if (!here()) return;
    const options = categoryOptions(value, id);
    if (!options || !target.matches(options.expected))
      throw new Error(
        t(
          "This item has changed. Refresh Home or reload the item before changing its category.",
        ),
      );
    const { expected, categories } = options;
    const nameOf = (item: Category | null) =>
      item ? displayName(item.name, item.id) : t("No category");
    const home = homeName(remote);
    // A drop can miss its folder. A choice from the list needs no second one.
    const dropped = destination !== undefined;
    if (destination === undefined) {
      const items = choices(categories, expected.current);
      if (!items.length) {
        const folder = kind === "automation" ? "Automations" : "Scripts";
        void window.showInformationMessage(
          t(
            "No {0} categories exist on {1}. Right-click {2} in Home and choose New Folder.",
            t(kind),
            home,
            t(folder),
          ),
        );
        return;
      }
      const picked = await window.showQuickPick(items, {
        title: `${t("Change category")} · ${id} · ${home}`,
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
        t("This folder changed in Home Assistant. Refresh Home and try again."),
      );
    if (selected?.id === expected.current?.id) return;
    if (dropped) {
      const answer = await window.showWarningMessage(
        t("Change the category of {0} on {1}?", id, home),
        {
          modal: true,
          detail: `${nameOf(expected.current)} → ${nameOf(selected)}\n${t("Only the Home Assistant category will change.")}`,
        },
        t(selected ? "Change Category" : "Remove Category"),
      );
      if (!answer || !here()) return;
    }
    await applyCategory(remote, expected, selected);
    if (here())
      window.setStatusBarMessage(
        "$(check) " + t("Updated category for {0}", id) + " · " + home,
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
      showFailure(error, t("Could not change this category."));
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
