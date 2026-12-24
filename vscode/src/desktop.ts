import { t } from "./i18n.ts";
import "./initialize-i18n.ts";
import { registerTerminal } from "./desktop/terminal/profile.ts";
import { desktopSocket } from "./desktop/socket.ts";
import type { PendingLogin } from "./connection/controller.ts";
import { registerHandoff } from "./desktop/handoff/receiver.ts";
import { studioSignIn } from "./desktop/studio-sign-in.ts";
import { studioConnection, studioFlow, studioHost } from "./desktop/studio.ts";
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
import { homeURL, studioHome } from "./connection/home.ts";
import { plainHome } from "./connection/reconnect.ts";
import { manualAddress } from "./connection/address.ts";
import type { ConnectingNotice } from "./connection/connecting.ts";
import { confirmPlainHTTP } from "./desktop/plain-http.ts";
import {
  commands,
  env,
  ProgressLocation,
  UIKind,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { memoryVersions } from "./editor/drafts/history/memory-store.ts";
import { beside, versionFiles } from "./desktop/version-files.ts";
import { register } from "./extension.ts";
import { clearHomePins } from "./editor/workspace/clear-pins.ts";
import { authorize, refresh, refreshSaved, revoke } from "./desktop/oauth.ts";

// Only a window that runs on this computer writes versions down.
function keptVersions(context: ExtensionContext, inStudio: boolean) {
  const memory = memoryVersions();
  if (inStudio || env.uiKind === UIKind.Web) return memory;

  const files = versionFiles(
    Uri.joinPath(context.globalStorageUri, "history").fsPath,
    context.secrets,
  );
  return env.remoteName === undefined ? files : beside(memory, files);
}

export function activate(context: ExtensionContext) {
  const inStudio = studioHost(process.env);
  const trusted = () => workspace.isTrusted;
  const studio = studioConnection(process.env, trusted);
  const homes = new Homes(context.secrets);
  async function allowsHTTP(home: string) {
    return !!(await homes.get(home))?.allowsHTTP;
  }
  async function signIn(
    address: string,
    name?: string,
    signal?: AbortSignal,
    stage?: (session: PendingLogin) => void,
    notice?: ConnectingNotice,
  ) {
    const home = homeURL(address);
    if (inStudio) return studioSignIn(home, signal);
    const known = await homes.get(home);
    let allows = known?.allowsHTTP;
    if (plainHome(home) && !allows) {
      notice?.hide();
      const choice = await confirmPlainHTTP(home, true);
      if (choice === "no") return;
      allows = choice === "always";
      notice?.show();
    }
    signal?.throwIfAborted();
    const saved = await homes.get(home);
    signal?.throwIfAborted();
    if (saved) {
      const token = await refresh(home, saved, signal);
      signal?.throwIfAborted();
      if (token) {
        if ((await homes.get(home))?.refreshToken !== saved.refreshToken)
          return;
        if (allows && !saved.allowsHTTP)
          await homes.allowHTTP(home, saved.refreshToken);
        return {
          token,
          watch: sessionWatch(context.secrets, homes, home, saved.refreshToken),
        };
      }
      if (!(await homes.forget(home, saved.refreshToken))) return;
      // Home Assistant ended this sign-in, so it ends here as well.
      await forgetVersions(home);
    }
    signal?.throwIfAborted();
    notice?.hide();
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
              ...(allows && { allowsHTTP: true }),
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
  const { disconnect, depart, forgetVersions } = register(context, {
    desktop: true,
    versions: keptVersions(context, inStudio),
    savedSignOut(remote) {
      return signOutForRemote(deps, remote);
    },
    socket: desktopSocket,
    registerHandoff,
    mcpProxy: inStudio ? undefined : desktopMcp,
    registerTerminal: inStudio ? undefined : registerTerminal,
    probe: probeWebSocket,
    signIn,
    discoverHomes: inStudio ? undefined : discover,
    savedHomes,
    pick: async () =>
      pickHome(
        await savedHomes(),
        inStudio ? "studio" : "desktop",
        inStudio ? undefined : discover,
      ),
    allowsHTTP,
    inStudio,
    askAddress: (home) => manualAddress(home, inStudio ? "studio" : "desktop"),
    async refresh(home, signal) {
      // Another network can have a home with the same name. Never send it a
      // saved sign-in by itself, unless somebody allowed that.
      if (plainHome(home) && !(await allowsHTTP(home))) return;
      let watch: ReturnType<typeof sessionWatch> | undefined;
      const token = await refreshSaved(homes, home, signal, (saved) => {
        watch = sessionWatch(context.secrets, homes, home, saved.refreshToken);
      });
      if (token && watch) return { token, watch };
    },
    studio,
    studioFlow: studioFlow(process.env, trusted),
  });
  const deps = {
    homes,
    ui: connectionUI,
    revoke,
    confirmNetwork: async (home: string) =>
      (await allowsHTTP(home)) ||
      (await confirmPlainHTTP(home, false)) !== "no",
    disconnect,
    depart,
    clearPins: (home: string) => clearHomePins(context, home),
    forgetVersions,
  };
  context.subscriptions.push(
    commands.registerCommand("spook.signOut", () => signOutHome(deps)),
    commands.registerCommand("spook.manageHomes", () => manageHomes(deps)),
  );
}
