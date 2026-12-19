import { commands, window, type ExtensionContext, type Uri } from "vscode";
import { displayName, homeHost, studioHome } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentRef, Draft, ManagedDocument } from "../drafts/draft.ts";
import type { ExplorerFile } from "./explorer-model.ts";

type Category = { id: string; name: string };
type Choice = { label: string; category: Category | null };

function category(value: unknown): value is Category {
  return (
    mapping(value) &&
    typeof value.id === "string" &&
    /^[a-zA-Z0-9_-]+$/.test(value.id) &&
    typeof value.name === "string" &&
    !!value.name.trim() &&
    !/[\p{Cc}\p{Cf}]/u.test(value.name)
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

function choices(categories: Category[], current: Category | null) {
  const items: Choice[] = categories
    .filter((item) => item.id !== current?.id)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((item) => ({
      label: "$(tag) " + displayName(item.name, item.id),
      category: { id: item.id, name: item.name },
    }));
  if (current)
    items.push({ label: "$(circle-slash) Remove category", category: null });
  return items;
}

async function applyCategory(
  remote: Remote,
  expected: Omit<NonNullable<ReturnType<typeof options>>, "categories">,
  selected: Category | null,
  address: string,
) {
  const id = expected.entity_id;
  const unconfirmed = `Could not confirm the category of ${id} on ${address}. Refresh that home's Explorer before trying again.`;
  let result: unknown;
  try {
    result = await remote.client.request("spook/editor/change_category", {
      ...expected,
      category: selected,
    });
  } catch (error) {
    if (mapping(error) && error.code === "conflict")
      throw new Error(
        "The document or categories changed in Home Assistant. Refresh and choose again.",
      );
    if (
      mapping(error) &&
      [
        "unauthorized",
        "not_editable",
        "negotiation_required",
        "storage_error",
      ].includes(String(error.code))
    )
      throw error;
    throw new Error(unconfirmed);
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
    throw new Error(unconfirmed);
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
  const selected = { id: destination.id, name: destination.name };
  if (
    kind === "dashboard" ||
    !id.startsWith(kind + ".") ||
    !category(selected) ||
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
    if (
      !categories.some((c) => c.id === selected.id && c.name === selected.name)
    )
      return false;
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
        "Connect to a home with a version of Spook that supports category changes.",
      );
      return;
    }
    const node = source && "ref" in source ? source : undefined;
    const uri =
      source && !("ref" in source)
        ? source
        : window.activeTextEditor?.document.uri;
    const draft = !node && uri ? lookup(uri) : undefined;
    const ref = node?.ref ?? draft?.ref;
    if (
      !ref ||
      ref.kind === "dashboard" ||
      (node ? node.remote !== remote : draft?.home !== remote.home)
    ) {
      void window.showInformationMessage(
        "Select a managed automation or script from the connected home.",
      );
      return;
    }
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
    if (
      !available ||
      (draft &&
        (draft.key !== available.key ||
          draft.revision !== available.revision)) ||
      (node?.traceKey && node.traceKey !== available.key)
    )
      throw new Error(
        "This document has changed. Refresh the Explorer or reload the document before changing its category.",
      );
    const { categories, ...expected } = available;
    const host = homeHost(remote.home);
    const address = remote.home === studioHome ? host : remote.home;
    if (destination === undefined) {
      const items = choices(categories, expected.current);
      if (!items.length) {
        const folder = ref.kind === "automation" ? "Automations" : "Scripts";
        void window.showInformationMessage(
          `No ${ref.kind} categories exist on ${host}. Right-click ${folder} in the Explorer and choose New Folder.`,
        );
        return;
      }
      const picked = await window.showQuickPick(items, {
        title: `Change category · ${id} · ${host}`,
        placeHolder: expected.current
          ? "Current category · " + expected.current.name
          : "Choose a category",
      });
      if (!picked || !here()) return;
      destination = picked.category;
    }
    // A folder may have been renamed or removed since the tree was drawn.
    const selected =
      destination === null
        ? null
        : categories.find(
            (item) =>
              item.id === destination?.id && item.name === destination.name,
          );
    if (selected === undefined)
      throw new Error(
        "This folder changed in Home Assistant. Refresh the Explorer and try again.",
      );
    if (selected?.id === expected.current?.id) return;
    const confirm = selected ? "Change Category" : "Remove Category";
    const answer = await window.showWarningMessage(
      `Change the category of ${id} on ${remote.name}?`,
      {
        modal: true,
        detail: `${address}\n${expected.current?.name ?? "No category"} → ${selected?.name ?? "No category"}\nOnly the Home Assistant category will change.`,
      },
      confirm,
    );
    if (answer !== confirm || !here()) return;
    await applyCategory(remote, expected, selected, address);
    if (here())
      window.setStatusBarMessage(
        `$(check) Updated category for ${id} · ${host}`,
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
          : "Could not change this category.",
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
