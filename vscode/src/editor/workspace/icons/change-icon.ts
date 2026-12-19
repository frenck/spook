import {
  commands,
  window,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import { homeHost, studioHome } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import type { Draft } from "../../drafts/draft.ts";
import type { ExplorerFile } from "../explorer-model.ts";
import type { HomeData } from "../../home/home-data.ts";
import { chooseDocumentIcon } from "../../icons/icon-picker.ts";
import { readDashboardIcon, changeDashboardIcon } from "./dashboard-icon.ts";

export async function pickDashboardIcon(
  doc: TextDocument,
  draft: Draft,
  current: () => Remote | undefined,
  homeData: () => HomeData | undefined,
  refresh: () => void,
) {
  const remote = current();
  const data = homeData();
  if (!remote || !data) throw new Error("Connect to Home Assistant first.");
  if (doc.isDirty || doc.getText() !== draft.text)
    throw new Error("Save or reload this dashboard before changing its icon.");

  const { key, revision } = draft;
  const { version } = doc;
  const valid = () =>
    current() === remote &&
    homeData() === data &&
    !doc.isClosed &&
    doc.version === version &&
    draft.key === key &&
    draft.revision === revision;
  const previous = await readDashboardIcon(remote, draft);
  if (!valid()) return;
  const host = homeHost(remote.home);
  const icon = await chooseDocumentIcon(
    data,
    `Change icon · ${key} · ${host}`,
    previous,
    valid,
  );
  if (icon === undefined || icon === (previous ?? null) || !valid()) return;
  await changeDashboardIcon(remote, draft, icon);
  if (current() === remote) {
    refresh();
    window.setStatusBarMessage(
      `$(check) Updated icon for ${key} · ${host}`,
      3500,
    );
  }
}

function iconOptions(value: unknown, id: string) {
  if (!mapping(value) || value.entity_id !== id) return;
  const { key, registry_id, revision, current } = value;
  if (
    typeof key !== "string" ||
    !key.trim() ||
    typeof registry_id !== "string" ||
    !registry_id.trim() ||
    typeof revision !== "string" ||
    !revision.trim() ||
    (current !== null && (typeof current !== "string" || !current.trim()))
  )
    return;
  return { entity_id: id, key, registry_id, revision, current };
}

type Expected = NonNullable<ReturnType<typeof iconOptions>>;

async function applyIcon(
  remote: Remote,
  expected: Expected,
  icon: string | null,
  address: string,
) {
  const unconfirmed = new Error(
    `Could not confirm the icon for ${expected.entity_id} on ${address}. Refresh that home's Explorer before trying again.`,
  );
  let result: unknown;
  try {
    result = await remote.client.request("spook/editor/change_icon", {
      ...expected,
      icon,
    });
  } catch (error) {
    if (mapping(error) && error.code === "conflict")
      throw new Error(
        "The document or icon changed in Home Assistant. Refresh and choose again.",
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
    throw unconfirmed;
  }
  if (
    !mapping(result) ||
    result.entity_id !== expected.entity_id ||
    result.icon !== icon
  )
    throw unconfirmed;
}

export function registerIconChange(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  homeData: () => HomeData | undefined,
  refresh?: () => void,
) {
  async function change(source?: ExplorerFile | Uri) {
    const remote = current();
    if (!remote?.client.result.capabilities.includes("editor.change_icon")) {
      void window.showInformationMessage(
        "Connect to a home with a version of Spook that supports icon changes.",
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
    const value = await remote.client.request("spook/editor/icon_options", {
      entity_id: id,
    });
    if (current() !== remote) return;
    const expected = iconOptions(value, id);
    if (
      !expected ||
      (draft &&
        (draft.key !== expected.key || draft.revision !== expected.revision)) ||
      (node?.traceKey && node.traceKey !== expected.key)
    )
      throw new Error(
        "This document or its icon changed. Refresh the Explorer or reload the document before changing the icon.",
      );
    const data = homeData();
    if (!data) return;
    const here = () =>
      current() === remote &&
      homeData() === data &&
      (node
        ? node.ref.id === id &&
          (!node.traceKey || node.traceKey === expected.key)
        : !!uri &&
          lookup(uri) === draft &&
          draft?.ref.id === id &&
          draft.key === expected.key &&
          draft.revision === expected.revision);
    if (!here()) return;
    const host = homeHost(remote.home);
    const icon = await chooseDocumentIcon(
      data,
      `Change icon · ${node?.label || id} · ${host}`,
      expected.current ?? undefined,
      here,
    );
    if (icon === undefined || icon === expected.current || !here()) return;
    const address = remote.home === studioHome ? host : remote.home;
    await applyIcon(remote, expected, icon, address);
    if (!here()) return;
    refresh?.();
    window.setStatusBarMessage(
      `$(check) Updated icon for ${id} · ${host}`,
      3500,
    );
    return true;
  }

  context.subscriptions.push(
    commands.registerCommand(
      "spook.changeIcon",
      async (source?: ExplorerFile | Uri) => {
        try {
          return await change(source);
        } catch (error) {
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : "Could not change this icon.",
          );
        }
      },
    ),
  );
}
