import { commands, window, type ExtensionContext } from "vscode";
import { manualAddress } from "../connection/address.ts";
import type { WebSessions } from "./sessions.ts";

export async function pickWebHome(sessions: WebSessions) {
  const saved = sessions.homes();
  if (saved.length) {
    const choice = await window.showQuickPick(
      [
        ...saved.map((home) => ({ label: home, home })),
        { label: "$(add) Connect to Another Home…", home: undefined },
      ],
      { title: "Home Assistant sessions in this tab" },
    );
    if (!choice) return;
    if (choice.home) return { home: choice.home };
  }
  const home = await manualAddress();
  return home ? { home } : undefined;
}

export function registerWebSignOut(
  context: ExtensionContext,
  sessions: WebSessions,
  disconnect: (home: string) => void,
) {
  context.subscriptions.push(
    commands.registerCommand("spook.signOut", async () => {
      const homes = sessions.homes();
      if (!homes.length) {
        void window.showInformationMessage(
          "No browser sign-ins in this tab. For a manually entered token, disconnect and revoke it in your Home Assistant profile.",
        );
        return;
      }
      const home = await window.showQuickPick(homes, {
        title: "Sign out of Home Assistant in this tab",
      });
      if (!home || !sessions.homes().includes(home)) return;
      disconnect(home);
      try {
        await sessions.signOut(home);
        void window.showInformationMessage("Signed out of " + home);
      } catch {
        void window.showWarningMessage(
          "Signed out locally. Revoke the session in your Home Assistant profile.",
        );
      }
    }),
  );
}
