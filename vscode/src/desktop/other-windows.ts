import { commands, Disposable, type ExtensionContext, window } from "vscode";

import {
  homeName,
  knowJoinedHomes,
  knowSavedHomes,
} from "../connection/home-name.ts";
import { joinedHomes } from "../connection/joined.ts";
import { t } from "../i18n.ts";
import { type Homes, sessionKey } from "./homes.ts";

// The windows of VS Code share the homes that are saved. This is what one window
// notices of the others.

// Another window can save, rename or forget a home as well.
export function followNames(
  { secrets }: Pick<ExtensionContext, "secrets">,
  homes: Pick<Homes, "list">,
) {
  // Answers can come in another order than the questions.
  let asked = 0;
  let known = 0;
  async function read() {
    const turn = ++asked;
    const list = await homes.list().catch(() => undefined);
    if (!list || turn < known) return;
    known = turn;
    knowSavedHomes(list);
  }

  void read();
  return secrets.onDidChange(({ key }) => {
    if (key === sessionKey) void read();
  });
}

// Another window can join the home of this one with another home. What this
// window has of it finds its new place when it starts again.
export function followJoins(
  context: ExtensionContext,
  current: () => string | undefined,
  keepBoth: (from: string, into: string) => Promise<boolean>,
) {
  // What VS Code keeps for all windows arrives a moment after the secrets do.
  const moment = 1500;
  let told = false;
  let connected: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function look() {
    const joined = joinedHomes(context.globalState);
    knowJoinedHomes(joined);
    const home =
      connected ?? context.workspaceState.get<string>("spook.connectedHome");
    const into = home && joined[home];
    if (told || !into) return;
    told = true;
    // When this fails, both tabs are still there with what was typed.
    await keepBoth(home, into).catch(() => false);
    const reload = t("Reload Window");
    const choice = await window.showInformationMessage(
      t(
        "The home of this window was joined with {0} in another window. Reload this window to go on. Drafts that are not saved yet stay.",
        homeName(into),
      ),
      reload,
    );
    if (choice === reload)
      await commands.executeCommand("workbench.action.reloadWindow");
  }
  const listener = context.secrets.onDidChange(({ key }) => {
    if (key !== sessionKey) return;
    // The connection ends together with the sign-in.
    connected = current() ?? connected;
    clearTimeout(timer);
    timer = setTimeout(() => void look(), moment);
  });
  return new Disposable(() => {
    clearTimeout(timer);
    listener.dispose();
  });
}
