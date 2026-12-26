import {
  commands,
  env,
  type ExtensionContext,
  type Tab,
  TabInputWebview,
  UIKind,
  window,
  workspace,
} from "vscode";

import { studioHome } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { showFailure } from "../open-update.ts";
import {
  configurationRoot,
  keepFolder,
  mountedFolder,
} from "../workspace/home-workspace.ts";
import { listFolders, Refused } from "./protocol.ts";
import { fileError } from "./reasons.ts";

export type Opening = [
  context: ExtensionContext,
  remote: Remote,
  current: () => Remote | undefined,
  hasDrafts: () => Promise<boolean>,
];

// VS Code does not say what its own pages are, like the one that welcomes
// people. Those and a page of Spook can go without the person missing them.
function canGo({ input, isDirty }: Tab) {
  if (isDirty) return false;
  return (
    input === undefined ||
    (input instanceof TabInputWebview && /\bspook\./.test(input.viewType))
  );
}

function occupied() {
  return (
    window.terminals.length > 0 ||
    window.tabGroups.all.some(({ tabs }) => !tabs.every(canGo))
  );
}

// A page in a browser loads again for a folder, and that costs the sign-in.
async function mayLoadAgain(remote: Remote, occupied: boolean) {
  const details = [
    t(
      "A browser does not keep your sign-in, so you sign in to {0} once more after that.",
      homeName(remote),
    ),
  ];
  if (occupied)
    details.unshift(
      t(
        "VS Code starts over with this folder. Your open editors and local drafts stay with a window without a folder.",
      ),
    );
  const choice = await window.showInformationMessage(
    t("Open the configuration folder of {0}?", homeName(remote)),
    { modal: true, detail: details.join("\n\n") },
    t("Open Here"),
  );
  return !!choice;
}

// Adds the configuration folder of the connected home to the Explorer. Says
// whether the window starts over for that.
export async function openConfigurationFolder(
  ...[context, remote, current, hasDrafts]: Opening
): Promise<boolean> {
  // Studio Code Server has the folder itself.
  if (remote.home === studioHome) return false;
  if (!workspace.isTrusted) {
    const manage = t("Manage Workspace Trust");
    const choice = await window.showInformationMessage(
      t(
        "Trust this workspace to open the configuration folder of {0}.",
        homeName(remote),
      ),
      manage,
    );
    if (choice) await commands.executeCommand("workbench.trust.manage");
    return false;
  }

  const valid = () => current() === remote && workspace.isTrusted;
  const known = !!mountedFolder(context, remote.home);
  const root = configurationRoot(context, remote);
  try {
    // Say what is wrong here, and not in a folder that stays empty.
    const [answer] = await listFolders(remote, [{ path: "" }]);
    if ("refused" in answer) throw answer.refused;
  } catch (error) {
    if (!valid()) return false;
    if (error instanceof Refused)
      void window.showErrorMessage(
        fileError(error, homeName(remote), root).message,
      );
    else
      showFailure(
        error,
        t("Could not open the configuration folder of {0}.", homeName(remote)),
      );
    return false;
  }
  if (!valid()) return false;

  function notOpened() {
    void window.showErrorMessage(
      t("Could not open the configuration folder of {0}.", homeName(remote)),
    );
    return false;
  }
  if (mountedFolder(context, remote.home)) {
    // It can be in a window this computer did not know the home of until now,
    // like one from a workspace file. The Explorer gave up on that folder, and
    // only looks again when the window starts over.
    if (known) await commands.executeCommand("revealInExplorer", root);
    else await commands.executeCommand("workbench.action.reloadWindow");
    return !known;
  }

  // What is open and the drafts of this window stay when the folder is added to
  // it. Without any, it becomes the window of this folder, with its name.
  const web = env.uiKind === UIKind.Web;
  const empty = !workspace.workspaceFolders?.length;
  const keep = occupied() || (await hasDrafts());
  if (!valid()) return false;
  if (!empty || workspace.workspaceFile || (keep && !web)) {
    const name = homeName(remote);
    try {
      await keepFolder(context, { home: remote.home, root }, name);
    } catch {
      return notOpened();
    }
    if (!valid()) return false;
    const at = workspace.workspaceFolders?.length ?? 0;
    const added = workspace.updateWorkspaceFolders(at, 0, { uri: root, name });
    return added ? empty : notOpened();
  }

  if (web && !(await mayLoadAgain(remote, keep))) return false;
  if (!valid()) return false;

  try {
    await keepFolder(context, { home: remote.home, root });
  } catch {
    return notOpened();
  }
  if (!valid()) return false;
  await commands.executeCommand("vscode.openFolder", root, {
    forceReuseWindow: true,
  });
  return true;
}
