import { t } from "../../../i18n.ts";
import { commands, window, type ExtensionContext } from "vscode";
import { displayName, homeHost } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import type { ExplorerFolder } from "../explorer-model.ts";

type Scope = "automation" | "script";
// The name is what we show. Home Assistant only accepts a change to the name
// it saved, which can hold characters we leave out.
type Category = { id: string; name: string; saved: string; icon?: string };

function category(row: unknown): Category | undefined {
  if (
    !mapping(row) ||
    typeof row.category_id !== "string" ||
    typeof row.name !== "string" ||
    !/^[a-zA-Z0-9_-]+$/.test(row.category_id)
  )
    return;
  const name = displayName(row.name, "");
  if (!name) return;
  const { icon } = row;
  const folder = { id: row.category_id, name, saved: row.name };
  if (icon == null) return folder;
  if (typeof icon === "string" && icon.trim() && !/[\p{Cc}\p{Cf}]/u.test(icon))
    return { ...folder, icon };
}

export async function categoryFolders(
  remote: Remote,
  scope: Scope,
): Promise<Category[]> {
  const { capabilities } = remote.client.result;
  if (
    !capabilities.includes("editor.change_category") &&
    !capabilities.includes("editor.edit_category")
  )
    return [];
  const result = await remote.client.request("config/category_registry/list", {
    scope,
  });
  const invalid = t(
    "Could not read the Home Assistant categories. Refresh and try again.",
  );
  if (!Array.isArray(result)) throw new Error(invalid);
  const folders = new Map<string, Category>();
  for (const row of result) {
    const folder = category(row);
    if (!folder || folders.has(folder.id)) throw new Error(invalid);
    folders.set(folder.id, folder);
  }
  return [...folders.values()];
}

export function validateName(value: string, folders: Category[]) {
  const name = value.trim();
  if (!name) return t("Enter a folder name.");
  if (name === "." || name === ".." || /[/\\]/.test(name))
    return t(
      "Enter a single folder name. Home Assistant categories cannot be nested.",
    );
  // Joining characters hold emoji like a family together.
  const plain = name.replace(/[\u200c\u200d]/gu, "");
  if (name.length > 120 || plain !== displayName(name, ""))
    return t(
      "Use at most 120 characters without control characters or icon markup.",
    );
  if (
    folders.some((folder) => folder.name.toLowerCase() === name.toLowerCase())
  )
    return t("A folder with this name already exists.");
}

export function registerNewFolder(
  context: ExtensionContext,
  current: () => Remote | undefined,
  refresh: () => void,
) {
  async function create(folder?: ExplorerFolder) {
    const remote = current();
    if (
      !remote ||
      folder?.remote !== remote ||
      (folder.kind !== "automation" && folder.kind !== "script") ||
      !Array.isArray(folder.categories) ||
      folder.unavailable
    ) {
      void window.showInformationMessage(
        t("Select Automations or Scripts in the home view."),
      );
      return;
    }
    if (!remote.client.result.capabilities.includes("editor.change_category")) {
      void window.showInformationMessage(
        t("This home needs a version of Spook that supports category changes."),
      );
      return;
    }
    const scope = folder.kind;
    const host = homeHost(remote.home);
    const folders = await categoryFolders(remote, scope);
    if (current() !== remote) return;
    const answer = await window.showInputBox({
      title: `${t("New Folder")} · ${folder.label} · ${host}`,
      prompt: t(
        "Create a Home Assistant {0} category on {1}.",
        t(scope),
        remote.name,
      ),
      placeHolder: t("Folder name"),
      validateInput: (value) => validateName(value, folders),
    });
    if (answer === undefined || current() !== remote || folder.kind !== scope)
      return;
    const problem = validateName(answer, folders);
    if (problem) throw new Error(problem);
    const name = answer.trim();
    let result: unknown;
    try {
      result = await remote.client.request("config/category_registry/create", {
        scope,
        name,
      });
    } catch (error) {
      if (mapping(error) && error.code === "invalid_info")
        throw new Error(
          t(
            "That folder name is already in use. Refresh and choose a different name.",
          ),
        );
      if (mapping(error) && error.code === "unauthorized") throw error;
      // A lost response can follow a successful write. Never retry automatically.
    }
    const created = category(result);
    if (
      !created ||
      !mapping(result) ||
      result.name !== name ||
      folders.some((item) => item.id === created.id)
    )
      throw new Error(
        t(
          "Could not confirm folder creation on {0}. Refresh the home view before trying again.",
          host,
        ),
      );
    if (current() !== remote) return;
    refresh();
    window.setStatusBarMessage(
      "$(check) " + t("Created {0} in {1}", name, folder.label) + " · " + host,
      3500,
    );
  }

  context.subscriptions.push(
    commands.registerCommand(
      "spook.newCategoryFolder",
      async (folder?: ExplorerFolder) => {
        try {
          await create(folder);
        } catch (error) {
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : t("Could not create this folder."),
          );
        }
      },
    ),
  );
}
