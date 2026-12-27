import { env, type ExtensionContext, UIKind, workspace } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { can } from "../../protocol/capabilities.ts";
import { openConfigurationFolder, type Opening } from "./open.ts";

const key = "spook.unfinishedConnect";

// Who connects in a window without a folder wants to see the home in there, so
// its folder opens by itself. The window starts over for that, in the middle of
// what comes after connecting. The new one does the rest.
export function firstFolder(
  context: ExtensionContext,
  current: Opening[2],
  hasDrafts: Opening[3],
) {
  const { globalState } = context;

  // Says whether the window starts over.
  async function open(remote: Remote) {
    if (workspace.workspaceFolders?.length || !workspace.isTrusted)
      return false;
    if (!can(remote, "editor.folder")) return false;
    // A browser does not keep a sign-in, so it would take a second one.
    if (env.uiKind === UIKind.Web) return false;

    await globalState.update(key, remote.home);
    const startsOver = await openConfigurationFolder(
      context,
      remote,
      current,
      hasDrafts,
    );
    if (!startsOver) await globalState.update(key, undefined);
    return startsOver;
  }

  // Says whether the person connected right before this window started over.
  async function goOn({ home }: Remote) {
    if (globalState.get(key) !== home) return false;
    await globalState.update(key, undefined);
    return true;
  }

  return { open, goOn };
}
