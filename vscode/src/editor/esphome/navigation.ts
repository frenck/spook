import { window, workspace, type WorkspaceFolder } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { compareText, t } from "../../i18n.ts";
import { tellTooOld } from "../open-update.ts";
import { devices } from "./devices.ts";
import { findFirmware, firmwareName } from "./files.ts";
import { nodeName } from "./identity.ts";

const problems = {
  missing: t(
    "No matching ESPHome YAML found under esphome/ in the linked configuration.",
  ),
  ambiguous: t(
    "Multiple ESPHome files declare this node. Resolve the duplicate names before opening it from Home Assistant.",
  ),
  incomplete: t(
    "Could not check every ESPHome file. Check file access and the size of the esphome folder.",
  ),
};

export function firmwareNavigation(
  current: () => Remote | undefined,
  linked: (folder: WorkspaceFolder) => boolean,
  diagram: (remote: Remote, id: string, name: string) => Promise<void>,
) {
  const notify = (message: string) => {
    void window.showInformationMessage(message);
  };
  function connection() {
    const remote = current();
    if (!remote || !workspace.isTrusted) return;
    if (!remote.client.result.capabilities.includes("editor.esphome")) {
      void tellTooOld(remote, "esphome");
      return;
    }
    const roots = () =>
      (workspace.workspaceFolders ?? []).filter(
        (folder) => folder.uri.scheme !== "spook" && linked(folder),
      );
    const folders = roots();
    if (!folders.length) {
      notify(
        t(
          "Link a Home Assistant configuration folder containing esphome/ to this home first.",
        ),
      );
      return;
    }
    const valid = () => {
      if (!workspace.isTrusted || current() !== remote) return false;
      const active = roots();
      return (
        active.length === folders.length &&
        folders.every(
          (folder, i) => active[i].uri.toString() === folder.uri.toString(),
        )
      );
    };
    return { remote, folders, valid };
  }

  async function open(deviceId?: string) {
    const session = connection();
    if (!session) return;
    const { remote, folders, valid } = session;
    const nodes = (await devices(remote))?.nodes;
    if (!valid()) return;
    if (!nodes)
      return notify(
        t("Could not read the ESPHome device list from Home Assistant."),
      );
    if (!nodes.size)
      return notify(
        t(
          "No ESPHome devices with a unique node name were found on this home.",
        ),
      );
    if (!deviceId) {
      const picked = await window.showQuickPick(
        Array.from(nodes, ([id, label]) => ({ id, label })).sort((a, b) =>
          compareText(a.label, b.label),
        ),
        {
          title: t("Open ESPHome configuration"),
          placeHolder: t("Find a node by its ESPHome name"),
        },
      );
      if (!picked || !valid()) return;
      deviceId = picked.id;
    }
    const name = nodes.get(deviceId);
    if (!name)
      return notify(
        t("Home Assistant could not verify this device’s ESPHome node name."),
      );
    const result = await findFirmware(folders, name, valid);
    if (!valid()) return;
    if ("problem" in result) return notify(problems[result.problem]);
    // The device or its file may have changed during the workspace search.
    const latest = await devices(remote);
    if (!valid()) return;
    if (latest?.nodes.get(deviceId) !== name)
      return notify(
        t("The device changed during the search. Refresh and try again."),
      );
    try {
      const doc = await workspace.openTextDocument(result.uri);
      if (!valid()) return;
      if (nodeName(doc.getText()) !== name)
        return notify(
          t("The ESPHome file changed during the search. Try again."),
        );
      await window.showTextDocument(doc, { preview: false });
    } catch {
      if (valid())
        notify(
          t(
            "Could not open the matched ESPHome file. Check file access and try again.",
          ),
        );
    }
  }

  async function impact() {
    const editor = window.activeTextEditor;
    const session = connection();
    if (!editor || !session) return;
    const { remote, folders, valid } = session;
    const doc = editor.document;
    const version = doc.version;
    const folder = workspace.getWorkspaceFolder(doc.uri);
    const active = () =>
      valid() &&
      !doc.isClosed &&
      version === doc.version &&
      window.activeTextEditor === editor;
    if (
      !folder ||
      !folders.some((root) => root.uri.toString() === folder.uri.toString())
    )
      return;
    const name = await firmwareName(folder, doc.uri);
    if (!active()) return;
    if (!name)
      return notify(
        t("Open a linked ESPHome configuration with a recognizable node name."),
      );
    const found = await findFirmware(folders, name, active);
    if (!active()) return;
    if ("problem" in found) return notify(problems[found.problem]);
    if (found.uri.toString() !== doc.uri.toString()) return;
    const nodes = (await devices(remote))?.nodes;
    if (!active()) return;
    const device = nodes && Array.from(nodes).find(([, node]) => node === name);
    if (!device)
      return notify(
        t("No unique device matches this ESPHome node on the connected home."),
      );
    await diagram(remote, device[0], name);
  }

  return { open, impact };
}
