import { commands, type ExtensionContext, window } from "vscode";

import { manualAddress } from "../connection/address.ts";
import type { Home } from "../connection/home.ts";
import { homeName, nameBesideAddress } from "../connection/home-name.ts";
import { chosenName, renamedNotice } from "../connection/rename.ts";
import { askHomeName } from "../connection/rename-prompt.ts";
import { clearHomePins } from "../editor/workspace/clear-pins.ts";
import { t } from "../i18n.ts";
import type { WebSessions } from "./sessions.ts";

function homeItem(entry: Home) {
  const label = nameBesideAddress(entry);
  return { label, description: entry.home, home: entry.home };
}

export async function renameWebHome(sessions: WebSessions, home: string) {
  // Each sign-in gets a distinct lifetime, even at the same address.
  const session = sessions.signal(home);
  const entry = sessions.homes().find((item) => item.home === home);
  if (!entry) return;
  const name = await askHomeName(entry);
  if (name === undefined || sessions.signal(home) !== session) return;

  sessions.rename(home, chosenName(name, entry));
  void window.showInformationMessage(renamedNotice(name, entry));
}

export async function pickWebHome(sessions: WebSessions) {
  const saved = sessions.homes();
  if (saved.length) {
    const choice = await window.showQuickPick(
      [
        ...saved.map(homeItem),
        { label: "$(add) " + t("Connect to Another Home…"), home: undefined },
      ],
      {
        title: t("Home Assistant sessions in this tab"),
        matchOnDescription: true,
      },
    );
    if (!choice) return;
    if (choice.home) return { home: choice.home };
  }
  const home = await manualAddress("", "web");
  return home ? { home, only: home } : undefined;
}

export function registerWebSignOut(
  context: ExtensionContext,
  sessions: WebSessions,
  disconnect: (home: string) => void | Promise<void>,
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
        homes.map(({ home }) => [home, sessions.signal(home)]),
      );
      const choice = await window.showQuickPick(homes.map(homeItem), {
        title: t("Sign out of Home Assistant in this tab"),
        matchOnDescription: true,
      });
      if (!choice) return;
      const { home } = choice;
      const name = homeName(home);
      const session = offered.get(home);
      if (!session || sessions.signal(home) !== session) return;
      try {
        await depart(home, "signOut", async () => {
          if (sessions.signal(home) !== session) return;
          void disconnect(home);
          // Detach this session before yielding to storage. A new login
          // at the same address must never be revoked by this command.
          const [revoked, cleared] = await Promise.allSettled([
            sessions.signOut(home),
            clearHomePins(context, home),
          ]);
          if (cleared.status === "rejected")
            void window.showWarningMessage(
              t("Could not clear pinned items or saved watches for this home."),
            );
          if (revoked.status === "rejected")
            void window.showWarningMessage(
              t(
                "Signed out locally. Revoke the session in your Home Assistant profile.",
              ),
            );
          else if (!sessions.signal(home))
            void window.showInformationMessage(t("Signed out of {0}", name));
        });
      } catch {
        void window.showWarningMessage(
          t("Could not check local drafts. Sign-out cancelled."),
        );
      }
    }),
  );
}
