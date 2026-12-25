import {
  commands,
  type ExtensionContext,
  type TextDocument,
  type Uri,
  window,
} from "vscode";

import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import type { Draft } from "../../drafts/draft.ts";
import type { HomeData } from "../../home/home-data.ts";
import { chooseDocumentIcon } from "../../icons/icon-picker.ts";
import { showFailure } from "../../open-update.ts";
import type { ExplorerFile } from "../explorer-model.ts";
import {
  changeRegistry,
  registryEntry,
  registryTarget,
} from "../registry-change.ts";
import { changeDashboardIcon, readDashboardIcon } from "./dashboard-icon.ts";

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
  const home = homeName(remote);
  const icon = await chooseDocumentIcon(
    data,
    `${t("Change Icon")} · ${key} · ${home}`,
    previous,
    valid,
  );
  if (icon === undefined || icon === (previous ?? null) || !valid()) return;
  await changeDashboardIcon(remote, draft, icon);
  if (current() === remote) {
    refresh();
    window.setStatusBarMessage(
      "$(check) " + t("Updated icon for {0}", key) + " · " + home,
      3500,
    );
  }
}

function iconOptions(value: unknown, id: string) {
  const entry = registryEntry(value, id);
  if (!entry || !mapping(value)) return;
  const { current } = value;
  if (current !== null && (typeof current !== "string" || !current.trim()))
    return;
  return { ...entry, current };
}

function applyIcon(
  remote: Remote,
  expected: NonNullable<ReturnType<typeof iconOptions>>,
  icon: string | null,
) {
  return changeRegistry(
    remote,
    "spook/editor/change_icon",
    { ...expected, icon },
    {
      conflict: t(
        "The item or icon changed in Home Assistant. Refresh and choose again.",
      ),
      unconfirmed: t(
        "Could not confirm the icon for {0} on {1}. Refresh Home before trying again.",
        expected.entity_id,
        homeName(remote),
      ),
    },
    (answer) => answer.icon === icon,
  );
}

export function registerIconChange(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  homeData: () => HomeData | undefined,
  changeDashboard: (source?: ExplorerFile | Uri) => Promise<void>,
  refresh: () => void,
) {
  function isDashboard(source?: ExplorerFile | Uri) {
    if (source && "ref" in source) return source.ref.kind === "dashboard";
    const uri = source ?? window.activeTextEditor?.document.uri;
    return !!uri && lookup(uri)?.kind === "dashboard";
  }

  async function change(source?: ExplorerFile | Uri) {
    const target = registryTarget(
      source,
      current(),
      lookup,
      "editor.change_icon",
      "icon",
    );
    if (!target) return;
    const { remote, id, node, uri, draft } = target;
    const value = await remote.client.request("spook/editor/icon_options", {
      entity_id: id,
    });
    if (current() !== remote) return;
    const expected = iconOptions(value, id);
    if (!expected || !target.matches(expected))
      throw new Error(
        t(
          "This item or its icon changed. Refresh Home or reload the item before changing the icon.",
        ),
      );
    const data = homeData();
    if (!data) return;
    const here = () =>
      current() === remote &&
      homeData() === data &&
      (node
        ? node.ref.id === id
        : !!uri && lookup(uri) === draft && draft?.ref.id === id) &&
      target.matches(expected);
    if (!here()) return;
    const home = homeName(remote);
    const icon = await chooseDocumentIcon(
      data,
      `${t("Change Icon")} · ${node?.label || id} · ${home}`,
      expected.current ?? undefined,
      here,
    );
    if (icon === undefined || icon === expected.current || !here()) return;
    await applyIcon(remote, expected, icon);
    if (!here()) return;
    refresh();
    window.setStatusBarMessage(
      "$(check) " + t("Updated icon for {0}", id) + " · " + home,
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
          showFailure(error, t("Could not change this icon."));
        }
      },
    ),
  );
}
