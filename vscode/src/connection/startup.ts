import { type ExtensionContext, workspace } from "vscode";

import { setContext } from "../context-key.ts";
import { recognizeConfiguration } from "../editor/configuration/link-offer.ts";
import {
  type HomeWorkspace,
  mountedHome,
} from "../editor/workspace/home-workspace.ts";
import type { ConnectionHost } from "./controller.ts";
import { linkedHome } from "./folder-link.ts";
import { studioHome } from "./home.ts";
import { connectedHomeKey } from "./joined.ts";
import { allowPlainHTTP, plainHome, resumable } from "./reconnect.ts";
import type { Remote } from "./session.ts";

type Connecting = Promise<Remote | undefined> | undefined;

// A window that starts goes back to the home it had, or to the home of its
// folder. That can take a look around first, or has to wait for trust.
export function startupHome(
  context: ExtensionContext,
  { desktop, studio, mayResume, inStudio = false }: ConnectionHost,
  folder: HomeWorkspace | undefined,
  steps: {
    // There is a home already, or one on its way. Or the window is closing.
    busy(): boolean;
    // By itself, without the person asking for it.
    goBack(home: string): Connecting;
    // Asks what it takes.
    connect(): Connecting;
  },
) {
  // Set while it is not known yet whether there is a home to go back to.
  let looking: Connecting;
  // Trust can be granted after activation, before the first connection.
  let awaitingTrust = desktop && !workspace.isTrusted;

  const canRemember = () =>
    desktop && workspace.isTrusted && !!workspace.workspaceFolders?.length;

  // Something else decides now which home this window has.
  function cancel() {
    looking = undefined;
  }

  // A connection or disconnect in this window supersedes saved startup state.
  function remember(home?: string) {
    awaitingTrust = false;
    cancel();
    if (canRemember())
      void context.workspaceState.update(
        connectedHomeKey,
        resumable(home) ?? "",
      );
  }

  function homeOfLink() {
    return workspace.workspaceFolders
      ?.map((root) => linkedHome(context.globalState, root, inStudio))
      .find(Boolean);
  }

  function restore(afterTrust = false) {
    if (!canRemember()) return;
    // VS Code starts over when a second folder joins a window, and that new
    // window was never connected. The same goes for a folder on a network share
    // that got another date. The folder of a home still says which home, and so
    // does one that is linked.
    const saved =
      context.workspaceState.get<string>(connectedHomeKey) ??
      (folder ? undefined : (mountedHome(context) ?? homeOfLink()));
    const plain = plainHome(saved ?? folder?.home);
    if (!plain || !mayResume || (folder && folder.home !== plain)) {
      void goTo(saved, afterTrust);
      return;
    }

    // Only the saved sign-in knows whether the person allowed plain HTTP.
    // When that cannot be read, plain HTTP is not allowed.
    const check = mayResume(plain)
      .catch(() => false)
      .then((allows) => {
        if (looking !== check) return;
        looking = undefined;
        if (!canRemember()) return;
        allowPlainHTTP(plain, allows);
        return goTo(saved, afterTrust);
      });
    looking = check;
  }

  function goTo(saved: string | undefined, afterTrust: boolean): Connecting {
    const home = resumable(saved ?? folder?.home);
    if (home && (!folder || folder.home === home)) return steps.goBack(home);
    // A person who disconnected left an empty one, and that stays so.
    if (saved !== undefined) return;
    // A LAN home needs explicit HTTP consent in this window.
    if (folder) return afterTrust ? undefined : steps.connect();
    if (!studio) return;

    // A manual selection or disconnect supersedes the asynchronous check.
    looking = hasConfiguration().then((found) => {
      if (!looking) return;
      looking = undefined;
      if (found && canRemember()) return steps.goBack(studioHome);
    });
  }

  async function hasConfiguration() {
    for (const root of workspace.workspaceFolders ?? []) {
      const { scheme } = root.uri;
      if (scheme !== "file" && scheme !== "vscode-remote") continue;
      if (await recognizeConfiguration(root)) return true;
      if (!looking) break;
    }
    return false;
  }

  function start() {
    void setContext("spook.canReconnect", false);
    if (!awaitingTrust) return restore();
    context.subscriptions.push(
      workspace.onDidGrantWorkspaceTrust(() => {
        if (!awaitingTrust || steps.busy()) return;
        awaitingTrust = false;
        restore(true);
      }),
    );
  }

  return { start, cancel, remember, looking: () => looking };
}
