import { t } from "../../../i18n.ts";
import { commands, window, type ExtensionContext } from "vscode";
import { displayName, homeHost } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import type { HomeData } from "../../home/home-data.ts";
import { chooseDocumentIcon } from "../../icons/icon-picker.ts";
import type { ExplorerCategory } from "../explorer-model.ts";
import { categoryFolders, validateName } from "./folders.ts";

type Change = "rename" | "icon" | "delete";

export function registerFolderEdits(
  context: ExtensionContext,
  current: () => Remote | undefined,
  homeData: () => HomeData | undefined,
  refresh: () => void,
) {
  const changed = t(
    "This folder changed in Home Assistant. Refresh the home view and try again.",
  );
  const nonempty = t(
    "Only empty folders can be deleted. Move the items out of this category in Home Assistant first.",
  );

  async function edit(change: Change, folder?: ExplorerCategory) {
    const remote = current();
    if (!remote?.client.result.capabilities.includes("editor.edit_category")) {
      void window.showInformationMessage(
        t(
          "Connect to a home with a version of Spook that supports editing category folders.",
        ),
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
        t("Select an automation or script category in the home view."),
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
    const { saved } = existing;

    const host = homeHost(remote.home);
    let value: string | null | undefined;
    if (change === "rename") {
      const others = folders.filter((item) => item.id !== id);
      const start = validateName(saved, others) ? name : saved;
      const answer = await window.showInputBox({
        title: `${t("Rename Folder")} · ${name} · ${host}`,
        prompt: t(
          "Rename this Home Assistant {0} category on {1}.",
          t(scope),
          remote.name,
        ),
        value: start,
        validateInput: (input) => validateName(input, others),
      });
      if (answer === undefined || !here()) return;
      value = answer.trim();
      if (value === start) return;
      const problem = validateName(answer, others);
      if (problem) throw new Error(problem);
    } else if (change === "icon") {
      const data = homeData();
      if (!data) return;
      const active = () => here() && homeData() === data;
      value = await chooseDocumentIcon(
        data,
        `${t("Change Icon")} · ${name} · ${host}`,
        icon,
        active,
      );
      if (!active() || value === undefined || value === (icon ?? null)) return;
    } else {
      const confirm = t("Delete Folder");
      const answer = await window.showWarningMessage(
        t("Delete the empty folder “{0}” on {1}?", name, remote.name),
        {
          modal: true,
          detail: t(
            "This removes the {0} category from Home Assistant on {1}.",
            t(scope),
            host,
          ),
        },
        confirm,
      );
      if (!answer || !here()) return;
      value = null;
    }

    const unconfirmed = new Error(
      t(
        "Could not confirm the folder change on {0}. Refresh the home view before trying again.",
        host,
      ),
    );
    let result: unknown;
    try {
      result = await remote.client.request("spook/editor/edit_category", {
        scope,
        category_id: id,
        name: saved,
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
            t("Choose a valid folder name that is not already in use."),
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
      result.name !== (change === "rename" ? value : saved) ||
      result.icon !== (change === "icon" ? value : (icon ?? null)) ||
      result.deleted !== (change === "delete")
    )
      throw unconfirmed;
    if (current() !== remote) return;
    refresh();
    const status =
      change === "delete"
        ? t("Deleted {0}", name)
        : change === "rename"
          ? t("Renamed {0} to {1}.", name, displayName(result.name, ""))
          : t("Updated icon for {0}", name);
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
              : t("Could not edit this folder."),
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
