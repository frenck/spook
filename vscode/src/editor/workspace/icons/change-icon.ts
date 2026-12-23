import { t } from "../../../i18n.ts";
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
import { registryChangeError, registryTarget } from "../registry-change.ts";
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
  if (!remote || !data) throw new Error(t("Connect to Home Assistant first."));
  if (doc.isDirty || doc.getText() !== draft.text)
    throw new Error(
      t("Save or reload this dashboard before changing its icon."),
    );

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
    `${t("Change Icon")} · ${key} · ${host}`,
    previous,
    valid,
  );
  if (icon === undefined || icon === (previous ?? null) || !valid()) return;
  await changeDashboardIcon(remote, draft, icon);
  if (current() === remote) {
    refresh();
    window.setStatusBarMessage(
      "$(check) " + t("Updated icon for {0}", key) + " · " + host,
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
    t(
      "Could not confirm the icon for {0} on {1}. Refresh the home view before trying again.",
      expected.entity_id,
      address,
    ),
  );
  let result: unknown;
  try {
    result = await remote.client.request("spook/editor/change_icon", {
      ...expected,
      icon,
    });
  } catch (error) {
    throw registryChangeError(
      error,
      t(
        "The document or icon changed in Home Assistant. Refresh and choose again.",
      ),
      unconfirmed,
    );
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
  changeDashboard: (source?: ExplorerFile | Uri) => Promise<void>,
  refresh?: () => void,
) {
  function isDashboard(source?: ExplorerFile | Uri) {
    if (source && "ref" in source) return source.ref.kind === "dashboard";
    const uri = source ?? window.activeTextEditor?.document.uri;
    return !!uri && lookup(uri)?.kind === "dashboard";
  }

  async function change(source?: ExplorerFile | Uri) {
    const remote = current();
    if (!remote?.client.result.capabilities.includes("editor.change_icon")) {
      void window.showInformationMessage(
        t(
          "Connect to a home with a version of Spook that supports icon changes.",
        ),
      );
      return;
    }
    const target = registryTarget(source, remote, lookup);
    if (!target) return;
    const { node, uri, draft, ref } = target;
    const id = ref.id;
    const value = await remote.client.request("spook/editor/icon_options", {
      entity_id: id,
    });
    if (current() !== remote) return;
    const expected = iconOptions(value, id);
    if (!expected || !target.matches(expected))
      throw new Error(
        t(
          "This document or its icon changed. Refresh the home view or reload the document before changing the icon.",
        ),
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
      `${t("Change Icon")} · ${node?.label || id} · ${host}`,
      expected.current ?? undefined,
      here,
    );
    if (icon === undefined || icon === expected.current || !here()) return;
    const address = remote.home === studioHome ? host : remote.home;
    await applyIcon(remote, expected, icon, address);
    if (!here()) return;
    refresh?.();
    window.setStatusBarMessage(
      "$(check) " + t("Updated icon for {0}", id) + " · " + host,
      3500,
    );
    return true;
  }

  context.subscriptions.push(
    commands.registerCommand(
      "spook.changeIcon",
      async (source?: ExplorerFile | Uri) => {
        if (isDashboard(source)) return changeDashboard(source);
        try {
          return await change(source);
        } catch (error) {
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : t("Could not change this icon."),
          );
        }
      },
    ),
  );
}
