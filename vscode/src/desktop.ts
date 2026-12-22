import { t } from "./i18n.ts";
import "./initialize-i18n.ts";
import { registerTerminal } from "./desktop/terminal/profile.ts";
import { desktopSocket } from "./desktop/socket.ts";
import type { PendingLogin } from "./connection/controller.ts";
import { registerHandoff } from "./desktop/handoff/receiver.ts";
import { studioSignIn } from "./desktop/studio-sign-in.ts";
import { studioConnection, studioHost } from "./desktop/studio.ts";
import { desktopMcp } from "./desktop/mcp-proxy.ts";
import { sessionWatch } from "./desktop/session-watch.ts";
import { Homes } from "./desktop/homes.ts";
import { probeWebSocket } from "./desktop/diagnosis.ts";
import {
  manageHomes,
  signOutHome,
  signOutForRemote,
} from "./desktop/connections/manage.ts";
import { connectionUI } from "./desktop/connections/ui.ts";
import { connectionFailure } from "./connection/diagnosis.ts";
import { discover } from "./desktop/discovery.ts";
import { pickHome } from "./desktop/picker.ts";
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
import { clearHomePins } from "./editor/workspace/clear-pins.ts";
import { authorize, refresh, refreshSaved, revoke } from "./desktop/oauth.ts";

export function activate(context: ExtensionContext) {
  const inStudio = studioHost(process.env);
  const studio = studioConnection(process.env, () => workspace.isTrusted);
  const homes = new Homes(context.secrets);
  async function confirmNetwork(home: string) {
    if (!plainLAN(new URL(home))) return true;
    return (
      (await window.showWarningMessage(
        t("Connect to {0} over unencrypted HTTP?", home),
        {
          modal: true,
          detail: t(
            "Only continue on a trusted network. Others on the network may be able to read your credentials. Use HTTPS when available.",
          ),
        },
        t("Connect"),
      )) !== undefined
    );
  }
  async function signIn(
    address: string,
    name?: string,
    signal?: AbortSignal,
    stage?: (session: PendingLogin) => void,
  ) {
    const home = homeURL(address);
    if (inStudio) return studioSignIn(home, signal);
    if (!(await confirmNetwork(home))) return;
    signal?.throwIfAborted();
    const saved = await homes.get(home);
    signal?.throwIfAborted();
    if (saved) {
      const token = await refresh(home, saved, signal);
      signal?.throwIfAborted();
      if (token) {
        if ((await homes.get(home))?.refreshToken !== saved.refreshToken)
          return;
        return {
          token,
          watch: sessionWatch(context.secrets, homes, home, saved.refreshToken),
        };
      }
      if (!(await homes.forget(home, saved.refreshToken))) return;
    }
    signal?.throwIfAborted();
    return window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: t("Sign in to Home Assistant in your browser"),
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
            signal
              ? AbortSignal.any([controller.signal, signal])
              : controller.signal,
          );
          const discard = () => {
            void revoke(home, login.session).catch(() => undefined);
          };
          if (controller.signal.aborted || signal?.aborted) {
            discard();
            return;
          }
          const accept = async () => {
            await homes.update(home, {
              name: name ?? saved?.name,
              ...login.session,
            });
            return sessionWatch(
              context.secrets,
              homes,
              home,
              login.session.refreshToken,
            );
          };
          const renew = (signal: AbortSignal) =>
            refresh(home, login.session, signal);
          if (stage) stage({ accept, discard, renew });
          else await accept();
          return login.accessToken;
        } catch (error) {
          const message = await connectionFailure(
            error,
            home,
            undefined,
            signal,
            t("Home Assistant sign-in failed or timed out. Try again."),
          );
          if (!cancel.isCancellationRequested && !signal?.aborted)
            void window.showErrorMessage(message);
          return;
        } finally {
          clearTimeout(timeout);
          subscription.dispose();
        }
      },
    );
  }

  async function savedHomes() {
    const entries = await homes.list();
    if (studio && workspace.isTrusted)
      entries.unshift({ home: studioHome, name: "Studio Code Server" });
    return entries;
  }
  const { disconnect, depart } = register(context, {
    desktop: true,
    savedSignOut(remote) {
      return signOutForRemote(deps, remote);
    },
    canRestoreWorkspace: async (home) => !inStudio && !!(await homes.get(home)),
    socket: desktopSocket,
    registerHandoff,
    mcpProxy: inStudio ? undefined : desktopMcp,
    registerTerminal: inStudio ? undefined : registerTerminal,
    probe: probeWebSocket,
    signIn,
    discoverHomes: inStudio ? undefined : discover,
    savedHomes,
    pick: async () => pickHome(await savedHomes()),
    async refresh(home, signal) {
      let watch: ReturnType<typeof sessionWatch> | undefined;
      const token = await refreshSaved(homes, home, signal, (saved) => {
        watch = sessionWatch(context.secrets, homes, home, saved.refreshToken);
      });
      if (token && watch) return { token, watch };
    },
    studio,
  });
  const deps = {
    homes,
    ui: connectionUI,
    revoke,
    confirmNetwork,
    disconnect,
    depart,
    clearPins: (home: string) => clearHomePins(context, home),
  };
  context.subscriptions.push(
    commands.registerCommand("spook.signOut", () => signOutHome(deps)),
    commands.registerCommand("spook.manageHomes", () => manageHomes(deps)),
  );
}
