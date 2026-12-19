import { commands, window, type ExtensionContext } from "vscode";
import { homeHost } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import type { HomeData } from "../../home/home-data.ts";
import { chooseDocumentIcon } from "../../icons/icon-picker.ts";
import type { ExplorerCategory } from "../explorer-model.ts";
import { categoryFolders, validateName } from "./folders.ts";

type Change = "rename" | "icon" | "delete";
const changed =
  "This folder changed in Home Assistant. Refresh the Explorer and try again.";
const nonempty =
  "Only empty folders can be deleted. Move the items out of this category in Home Assistant first.";

export function registerFolderEdits(
  context: ExtensionContext,
  current: () => Remote | undefined,
  homeData: () => HomeData | undefined,
  refresh: () => void,
) {
  async function edit(change: Change, folder?: ExplorerCategory) {
    const remote = current();
    if (!remote?.client.result.capabilities.includes("editor.edit_category")) {
      void window.showInformationMessage(
        "Connect to a home with a version of Spook that supports editing category folders.",
      );
      return;
    }
    if (
      folder?.remote !== remote ||
      folder.kind !== "category" ||
      (folder.scope !== "automation" && folder.scope !== "script") ||
      !Array.isArray(folder.children)
    ) {
      void window.showInformationMessage(
        "Select an automation or script category in the connected home's Explorer.",
      );
      return;
    }
    if (change === "delete" && folder.children.length) {
      void window.showInformationMessage(nonempty);
      return;
    }
    const { scope, id, label: name, icon } = folder;
    const here = () =>
      current() === remote &&
      folder.remote === remote &&
      folder.scope === scope &&
      folder.id === id &&
      folder.label === name &&
      folder.icon === icon &&
      (change !== "delete" || !folder.children.length);
    const folders = await categoryFolders(remote, scope);
    if (!here()) return;
    const existing = folders.find((item) => item.id === id);
    if (!existing || existing.name !== name || existing.icon !== icon)
      throw new Error(changed);

    const host = homeHost(remote.home);
    let value: string | null | undefined;
    if (change === "rename") {
      const others = folders.filter((item) => item.id !== id);
      const answer = await window.showInputBox({
        title: `Rename Folder · ${name} · ${host}`,
        prompt: `Rename this Home Assistant ${scope} category on ${remote.name}.`,
        value: name,
        validateInput: (input) => validateName(input, others),
      });
      if (answer === undefined || !here()) return;
      value = answer.trim();
      if (value === name) return;
      const problem = validateName(answer, others);
      if (problem) throw new Error(problem);
    } else if (change === "icon") {
      const data = homeData();
      if (!data) return;
      const active = () => here() && homeData() === data;
      value = await chooseDocumentIcon(
        data,
        `Change Folder Icon · ${name} · ${host}`,
        icon,
        active,
      );
      if (!active() || value === undefined || value === (icon ?? null)) return;
    } else {
      const confirm = "Delete Folder";
      const answer = await window.showWarningMessage(
        `Delete the empty folder “${name}” on ${remote.name}?`,
        {
          modal: true,
          detail: `This removes the ${scope} category from Home Assistant on ${host}.`,
        },
        confirm,
      );
      if (answer !== confirm || !here()) return;
      value = null;
    }

    const unconfirmed = new Error(
      `Could not confirm the folder change on ${host}. Refresh the Explorer before trying again.`,
    );
    let result: unknown;
    try {
      result = await remote.client.request("spook/editor/edit_category", {
        scope,
        category_id: id,
        name,
        icon: icon ?? null,
        change,
        value,
      });
    } catch (error) {
      if (mapping(error)) {
        if (error.code === "conflict") throw new Error(changed);
        if (error.code === "not_editable" && change === "delete")
          throw new Error(nonempty);
        if (error.code === "invalid_config" && change === "rename")
          throw new Error(
            "Choose a valid folder name that is not already in use.",
          );
        if (
          [
            "invalid_config",
            "unauthorized",
            "not_editable",
            "negotiation_required",
            "storage_error",
          ].includes(String(error.code))
        )
          throw error;
      }
      throw unconfirmed;
    }
    if (
      !mapping(result) ||
      result.category_id !== id ||
      result.name !== (change === "rename" ? value : name) ||
      result.icon !== (change === "icon" ? value : (icon ?? null)) ||
      result.deleted !== (change === "delete")
    )
      throw unconfirmed;
    if (current() !== remote) return;
    refresh();
    const status =
      change === "delete"
        ? `Deleted ${name}`
        : change === "rename"
          ? `Renamed ${name} to ${value}`
          : `Updated icon for ${name}`;
    window.setStatusBarMessage(`$(check) ${status} · ${host}`, 3500);
  }

  function register(command: string, change: Change) {
    return commands.registerCommand(
      command,
      async (folder?: ExplorerCategory) => {
        try {
          await edit(change, folder);
        } catch (error) {
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : "Could not edit this folder.",
          );
        }
      },
    );
  }
  context.subscriptions.push(
    register("spook.renameCategoryFolder", "rename"),
    register("spook.changeCategoryIcon", "icon"),
    register("spook.deleteCategoryFolder", "delete"),
  );
}
