import "./initialize-i18n.ts";

import type { ExtensionContext } from "vscode";

import { manualAddress } from "./connection/address.ts";
import { shareLinks } from "./connection/folder-link.ts";
import { register } from "./extension.ts";
import { registerWebHandoff } from "./web/handoff.ts";
import { pickWebHome, registerWebSignOut, renameWebHome } from "./web/homes.ts";
import { registerWebSignIn } from "./web/sign-in.ts";

// VS Code in a browser starts here.
export function activate(context: ExtensionContext) {
  shareLinks(context);
  const { signIn, sessions } = registerWebSignIn(context);
  function access(home: string, token?: string) {
    const watch = token && sessions.repairWatch(home);
    return token && watch ? { token, watch } : token;
  }
  const { disconnect, depart } = register(context, {
    desktop: false,
    registerHandoff: registerWebHandoff,
    async signIn(home, signal, stage, _notice, offer) {
      return access(home.home, await signIn(home, signal, stage, offer));
    },
    savedHomes: async () => sessions.homes(),
    renameHome: async (home) => renameWebHome(sessions, home),
    tellSharedName: async (home, others) =>
      sessions.tellSharedName(home, others),
    pick: () => pickWebHome(sessions),
    askAddress: (home) => manualAddress(home, "web"),
    refresh: async (home, signal) =>
      access(home, await sessions.resume(home, signal)),
  });
  registerWebSignOut(context, sessions, disconnect, depart);
}
