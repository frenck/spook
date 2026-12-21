import { t } from "../i18n.ts";
import { clearHomePins } from "../editor/workspace/clear-pins.ts";
import { commands, window, type ExtensionContext } from "vscode";
import { manualAddress } from "../connection/address.ts";
import type { WebSessions } from "./sessions.ts";

export async function pickWebHome(sessions: WebSessions) {
  const saved = sessions.homes();
  if (saved.length) {
    const choice = await window.showQuickPick(
      [
        ...saved.map((home) => ({ label: home, home })),
        { label: "$(add) " + t("Connect to Another Home…"), home: undefined },
      ],
      { title: t("Home Assistant sessions in this tab") },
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
          t(
            "No browser sign-ins in this tab. For a manually entered token, disconnect and revoke it in your Home Assistant profile.",
          ),
        );
        return;
      }
      // Each sign-in gets a distinct lifetime, even at the same address.
      const offered = new Map(
        homes.map((home) => [home, sessions.signal(home)]),
      );
      const home = await window.showQuickPick(homes, {
        title: t("Sign out of Home Assistant in this tab"),
      });
      if (!home) return;
      const session = offered.get(home);
      if (!session || sessions.signal(home) !== session) return;
      try {
        await depart(home, "signOut", async () => {
          if (sessions.signal(home) !== session) return;
          disconnect(home);
          // Detach this session before yielding to storage. A new login
          // at the same address must never be revoked by this command.
          const [revoked, cleared] = await Promise.allSettled([
            sessions.signOut(home),
            clearHomePins(context, home),
          ]);
          if (cleared.status === "rejected")
            void window.showWarningMessage(
              t(
                "Could not clear pinned documents or saved watches for this home.",
              ),
            );
          if (revoked.status === "rejected")
            void window.showWarningMessage(
              t(
                "Signed out locally. Revoke the session in your Home Assistant profile.",
              ),
            );
          else if (!sessions.signal(home))
            void window.showInformationMessage(t("Signed out of {0}", home));
        });
      } catch {
        void window.showWarningMessage(
          t("Could not check local drafts. Sign-out cancelled."),
        );
      }
    }),
  );
}
