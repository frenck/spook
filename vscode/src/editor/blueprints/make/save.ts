import { window, type WorkspaceFolder } from "vscode";

import { studioHome } from "../../../connection/home.ts";
import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import {
  changePath,
  Refused,
  writeWhole,
} from "../../configuration-folder/protocol.ts";
import { reasonText } from "../../configuration-folder/reasons.ts";
import { studioPath } from "../../operations/home-folder.ts";
import { type BlueprintKind, validPath } from "../catalog.ts";
import { idOf } from "./inputs.ts";
import { folderOf } from "./words.ts";

const ownFolder = "my_blueprints";

// Why the blueprint cannot go to the home from here, if that is so.
export function whyNotSaved(
  remote: Remote | undefined,
  home: string | undefined,
  // The configuration folder itself, in Studio Code Server.
  studioFolder: WorkspaceFolder | undefined,
) {
  if (!remote)
    return t(
      "Spook is not connected to your home, so it cannot save the blueprint there.",
    );
  if (home !== remote.home)
    return t(
      "Spook is connected to {0}, and this belongs to another home. So it cannot save the blueprint there.",
      homeName(remote),
    );
  if (remote.home === studioHome)
    return studioFolder
      ? undefined
      : t(
          "Open the folder {0} in Studio Code Server, and Spook can save the blueprint there.",
          studioPath,
        );
  if (!can(remote, "editor.folder"))
    return t(
      "Spook cannot get to the configuration folder of your home from here. That needs an administrator, and a Spook in Home Assistant that can do this.",
    );
}

export function suggestedPath(name: string) {
  return `${ownFolder}/${idOf(name) || "blueprint"}.yaml`;
}

function complete(path: string) {
  const trimmed = path.trim();
  return /\.yaml$/.test(trimmed) ? trimmed : trimmed + ".yaml";
}

function pathProblem(path: string) {
  const whole = complete(path);
  if (!whole.includes("/"))
    return t("Put it in a folder, like {0}.", `${ownFolder}/${whole}`);
  if (!validPath(whole))
    return t(
      "Home Assistant cannot use this name. Use letters, numbers and dashes, with one slash after the folder.",
    );
}

function askPath(kind: BlueprintKind, path: string, exists: boolean) {
  const start = path.lastIndexOf("/") + 1;
  return window.showInputBox({
    title: t("Save the blueprint"),
    prompt: exists
      ? t("There is a blueprint with this name already. Choose another name.")
      : t("The folder and the name of the file, in {0}", folderOf(kind)),
    value: path,
    valueSelection: [start, path.length - ".yaml".length],
    ignoreFocusOut: true,
    validateInput: pathProblem,
  });
}

// One step at a time. A folder that is there already is fine.
async function makeFolders(remote: Remote, file: string) {
  const parts = file.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++)
    try {
      await changePath(remote, parts.slice(0, i).join("/"), { make: true });
    } catch (error) {
      if (!(error instanceof Refused) || error.reason !== "exists") throw error;
    }
}

export async function saveAtHome(
  remote: Remote,
  file: string,
  text: string,
  check: () => void,
) {
  try {
    await makeFolders(remote, file);
    check();
    const bytes = new TextEncoder().encode(text);
    await writeWhole(remote, file, bytes, { nothing: true });
    return true;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.reason === "exists") return false;
    throw new Error(reasonText(error, homeName(remote)));
  }
}

// Asks for a name until there is one that is free. Gives back the path of the
// new file, the way an automation names it.
export async function saveNew(
  kind: BlueprintKind,
  name: string,
  check: () => void,
  // Whether it is saved. It is not when there is a file with that name.
  write: (file: string) => Promise<boolean>,
): Promise<string | undefined> {
  let path = suggestedPath(name);
  for (let exists = false; ; exists = true) {
    const answer = await askPath(kind, path, exists);
    if (answer === undefined) return;
    check();

    path = complete(answer);
    if (await write(`${folderOf(kind)}/${path}`)) return path;
  }
}
