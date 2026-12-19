import { studioConnection } from "./desktop/studio.ts";
import { Homes } from "./desktop/homes.ts";
import { pickHome, homeItem } from "./desktop/picker.ts";
import { homeURL, plainLAN, studioHome } from "./connection/home.ts";
import {
  commands,
  env,
  ProgressLocation,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { register } from "./extension.ts";
import { authorize, refresh, revoke } from "./desktop/oauth.ts";

export function activate(context: ExtensionContext) {
  const studio = studioConnection(process.env, () => workspace.isTrusted);
  const homes = new Homes(context.secrets);
  async function confirmNetwork(home: string) {
    if (!plainLAN(new URL(home))) return true;
    return (
      (await window.showWarningMessage(
        `Connect to ${home} over unencrypted HTTP?`,
        {
          modal: true,
          detail:
            "Only continue on a trusted network. Others on the network may be able to read your credentials. Use HTTPS when available.",
        },
        "Connect",
      )) === "Connect"
    );
  }
  async function signOut() {
    const list = await homes.list();
    if (!list.length) {
      void window.showInformationMessage(
        "No Home Assistant sessions are signed in.",
      );
      return;
    }
    const choice = await window.showQuickPick(list.map(homeItem), {
      title: "Sign out of Home Assistant",
      matchOnDescription: true,
    });
    if (!choice) return;
    const saved = await homes.get(choice.home);
    if (!saved || !(await confirmNetwork(saved.home))) return;
    try {
      await revoke(saved.home, saved);
    } catch {
      void window.showWarningMessage(
        "Signed out locally. Revoke the session in your Home Assistant profile.",
      );
    }
    disconnect(saved.home);
    await homes.update(saved.home);
    void window.showInformationMessage(`Signed out of ${saved.home}`);
  }

  async function signIn(address: string, name?: string) {
    const home = homeURL(address);
    if (!(await confirmNetwork(home))) return;
    const saved = await homes.get(home);
    if (saved) {
      const token = await refresh(home, saved);
      if (token) return token;
      await homes.update(home);
    }
    return window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: "Sign in to Home Assistant in your browser",
        cancellable: true,
      },
      async (_, cancel) => {
        const controller = new AbortController();
        const subscription = cancel.onCancellationRequested(() =>
          controller.abort(),
        );
        const timeout = setTimeout(() => controller.abort(), 180000);
        try {
          const login = await authorize(
            home,
            (url) => env.openExternal(Uri.parse(url)),
            controller.signal,
          );
          await homes.update(home, { name, ...login.session });
          return login.accessToken;
        } catch {
          if (!cancel.isCancellationRequested)
            void window.showErrorMessage(
              "Home Assistant sign-in failed or timed out. Try again.",
            );
          return;
        } finally {
          clearTimeout(timeout);
          subscription.dispose();
        }
      },
    );
  }

  const disconnect = register(
    context,
    signIn,
    async () => {
      const entries = await homes.list();
      if (studio && workspace.isTrusted)
        entries.unshift({ home: studioHome, name: "Studio Code Server" });
      return pickHome(entries);
    },
    async (home, signal) => {
      const saved = await homes.get(home);
      if (saved && !signal.aborted) return refresh(home, saved, signal);
    },
    studio,
  );
  context.subscriptions.push(
    commands.registerCommand("spook.signOut", signOut),
  );
}
