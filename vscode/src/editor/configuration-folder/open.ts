import {
  commands,
  env,
  type ExtensionContext,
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

// Only a page of Spook itself can go without the person missing it.
function occupied() {
  return window.tabGroups.all.some((group) =>
    group.tabs.some(
      ({ input, isDirty }) => isDirty || !(input instanceof TabInputWebview),
    ),
  );
}

// Adds the configuration folder of the connected home to the Explorer. Only
// ever because the person asked.
export async function openConfigurationFolder(
  context: ExtensionContext,
  remote: Remote,
  current: () => Remote | undefined,
  hasDrafts: () => Promise<boolean>,
) {
  // Studio Code Server has the folder itself.
  if (remote.home === studioHome) return;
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
    return;
  }

  const valid = () => current() === remote && workspace.isTrusted;
  const known = !!mountedFolder(context, remote.home);
  const root = configurationRoot(context, remote);
  try {
    // Say what is wrong here, and not in a folder that stays empty.
    const [answer] = await listFolders(remote, [{ path: "" }]);
    if ("refused" in answer) throw answer.refused;
  } catch (error) {
    if (!valid()) return;
    if (!(error instanceof Refused))
      return showFailure(
        error,
        t("Could not open the configuration folder of {0}.", homeName(remote)),
      );
    void window.showErrorMessage(
      fileError(error, homeName(remote), root).message,
    );
    return;
  }
  if (!valid()) return;

  const notOpened = () =>
    void window.showErrorMessage(
      t("Could not open the configuration folder of {0}.", homeName(remote)),
    );
  if (mountedFolder(context, remote.home)) {
    // It can be in a window this computer did not know the home of until now,
    // like one from a workspace file. The Explorer gave up on that folder, and
    // only looks again when the window starts over.
    if (known) await commands.executeCommand("revealInExplorer", root);
    else await commands.executeCommand("workbench.action.reloadWindow");
    return;
  }

  const folders = workspace.workspaceFolders ?? [];
  if (folders.length) {
    const name = homeName(remote);
    try {
      await keepFolder(context, { home: remote.home, root }, name);
    } catch {
      return notOpened();
    }
    if (!valid()) return;
    const at = workspace.workspaceFolders?.length ?? 0;
    if (
      !workspace.updateWorkspaceFolders(at, 0, {
        uri: root,
        name,
      })
    )
      notOpened();
    return;
  }

  // An empty window becomes the window of this folder. VS Code starts over for
  // that, so what is open and the drafts of this window would be out of sight.
  const web = env.uiKind === UIKind.Web;
  const keep = occupied() || (await hasDrafts());
  if (!valid()) return;
  let newWindow = false;
  if (keep || web) {
    const here = { title: t("Open Here") };
    const separate = { title: t("Open in New Window") };
    const choice = await window.showInformationMessage(
      t("Open the configuration folder of {0}?", homeName(remote)),
      {
        modal: true,
        detail: [
          keep &&
            t(
              "VS Code starts over with this folder. Your open editors and local drafts stay with a window without a folder.",
            ),
          web &&
            t(
              "A browser does not keep your sign-in, so you sign in to {0} once more after that.",
              homeName(remote),
            ),
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
      ...(web ? [here] : [separate, here]),
    );
    if (!choice || !valid()) return;
    newWindow = choice === separate;
  }

  try {
    await keepFolder(context, { home: remote.home, root });
  } catch {
    return notOpened();
  }
  if (!valid()) return;
  await commands.executeCommand(
    "vscode.openFolder",
    root,
    newWindow ? { forceNewWindow: true } : { forceReuseWindow: true },
  );
}
