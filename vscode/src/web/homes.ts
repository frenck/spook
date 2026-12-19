import { clearEntityWatches } from "../editor/explore/tree/watch.ts";
import { templatePins } from "../editor/watch/storage.ts";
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
  depart: (
    home: string,
    action: "signOut",
    leave: () => Promise<void>,
  ) => Promise<void>,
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
      // Each sign-in gets a distinct lifetime, even at the same address.
      const offered = new Map(
        homes.map((home) => [home, sessions.signal(home)]),
      );
      const home = await window.showQuickPick(homes, {
        title: "Sign out of Home Assistant in this tab",
      });
      if (!home) return;
      const session = offered.get(home);
      if (!session || sessions.signal(home) !== session) return;
      try {
        await depart(home, "signOut", async () => {
          if (sessions.signal(home) !== session) return;
          disconnect(home);
          try {
            await Promise.all([
              templatePins(context.secrets).clear(home),
              clearEntityWatches(context.globalState, home),
            ]);
          } catch {
            void window.showWarningMessage(
              "Could not clear saved watches for this home.",
            );
          }
          try {
            await sessions.signOut(home);
            void window.showInformationMessage("Signed out of " + home);
          } catch {
            void window.showWarningMessage(
              "Signed out locally. Revoke the session in your Home Assistant profile.",
            );
          }
        });
      } catch {
        void window.showWarningMessage(
          "Could not check local drafts. Sign-out cancelled.",
        );
      }
    }),
  );
}
