import "./initialize-i18n.ts";

import {
  commands,
  env,
  type ExtensionContext,
  UIKind,
  Uri,
  window,
  workspace,
} from "vscode";

import { manualAddress } from "./connection/address.ts";
import { explaining, noAnswer } from "./connection/diagnosis.ts";
import { shareLinks } from "./connection/folder-link.ts";
import { homeURL, studioHome } from "./connection/home.ts";
import { knowJoinedHomes } from "./connection/home-name.ts";
import { HomeProblem } from "./connection/home-problem.ts";
import type { ConnectionHost, GetPast } from "./connection/host.ts";
import { forgetJoined, joinedHomes, moveLinks } from "./connection/joined.ts";
import { asking } from "./connection/open-questions.ts";
import { ownContract } from "./connection/opening.ts";
import { connectHome, type SessionWatch } from "./connection/session.ts";
import { askCertificate } from "./desktop/connections/certificate.ts";
import { askHeaders } from "./desktop/connections/headers.ts";
import {
  type ConnectionDeps,
  manageHomes,
  renameSavedHome,
  signOutForRemote,
  signOutHome,
} from "./desktop/connections/manage.ts";
import { addressOffer } from "./desktop/connections/offer-address.ts";
import { connectionUI } from "./desktop/connections/ui.ts";
import { probeWebSocket } from "./desktop/diagnosis.ts";
import { discover } from "./desktop/discovery.ts";
import { registerHandoff } from "./desktop/handoff/receiver.ts";
import { registerStudioHandoff } from "./desktop/handoff/studio.ts";
import { Homes } from "./desktop/homes.ts";
import { finishJoins, offerJoin } from "./desktop/join.ts";
import { desktopMcp } from "./desktop/mcp-proxy.ts";
import { followJoins, followNames } from "./desktop/other-windows.ts";
import { homeFetch } from "./desktop/pass.ts";
import { pickHome } from "./desktop/picker.ts";
import { prove } from "./desktop/proof.ts";
import { sessionWatch } from "./desktop/session-watch.ts";
import { savedSignIn } from "./desktop/sign-in.ts";
import { desktopSocket } from "./desktop/socket.ts";
import {
  studioConnection,
  studioFlow,
  studioHost,
  studioMcp,
} from "./desktop/studio.ts";
import { studioSignIn } from "./desktop/studio-sign-in.ts";
import { registerTerminal } from "./desktop/terminal/profile.ts";
import { beside, versionFiles } from "./desktop/version-files.ts";
import { memoryVersions } from "./editor/drafts/history/memory-store.ts";
import { clearHomePins } from "./editor/workspace/clear-pins.ts";
import { register } from "./extension.ts";
import { t } from "./i18n.ts";
import { manifestOf } from "./manifest.ts";

// How to get to a home. Studio Code Server has another way than a computer.
type WayIn = Pick<ConnectionHost, "signIn" | "pick" | "askAddress"> &
  Partial<ConnectionHost>;

const proveNow: ConnectionDeps["prove"] = (address, { refreshToken }) =>
  prove(address, refreshToken, AbortSignal.timeout(10_000));

// Something in front of a home can keep Spook from asking for that proof. Then
// the person hears what it is, when they can do something about it.
const proveOrExplain: ConnectionDeps["prove"] = async (address, session) => {
  try {
    await proveNow(address, session);
  } catch (error) {
    // Looking again would only take as long, or find nothing that can be added.
    if (noAnswer(error) || address.startsWith("http:")) throw error;

    await explaining(probeWebSocket)(address).catch((cause: unknown) => {
      if (cause instanceof HomeProblem && cause.past) throw cause;
    });
    throw error;
  }
};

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
  const joined = () => joinedHomes(context.globalState);
  knowJoinedHomes(joined());
  shareLinks(context);
  for (const state of [context.workspaceState, context.globalState])
    moveLinks(state, joined());
  context.subscriptions.push(followNames(context, homes));

  function watchSaved(home: string, refreshToken: string): SessionWatch {
    const watch = sessionWatch(context.secrets, homes, home, refreshToken);
    return async (remote) => {
      const subscription = await watch(remote);
      void homes.learn(home, remote.name, refreshToken).catch(() => undefined);
      return subscription;
    };
  }

  const saved = savedSignIn({
    homes,
    joined,
    probe: probeWebSocket,
    watchSaved,
    forgetVersions: (home) => forgetVersions(home),
    hideVersions: (home) => hideVersions(home),
    open: async (place, token, signal) =>
      connectHome(
        place,
        token,
        {
          version: manifestOf(context).version,
          contract: await ownContract(context),
          closed: () => undefined,
          signal,
        },
        desktopSocket,
      ),
  });

  async function savedHomes() {
    const entries = await homes.list();
    if (studio && workspace.isTrusted) entries.unshift({ home: studioHome });
    return entries;
  }
  const versions = keptVersions(context, inStudio);
  const getPast: GetPast = async (way, address) => {
    const ask = way === "certificate" ? askCertificate : askHeaders;
    return ask(homes, address).catch(() => {
      // The error can hold what was to be saved.
      void window.showErrorMessage(t("Could not save this. Try again."));
      return false;
    });
  };

  // Studio Code Server runs in its own home, and signs in by way of the
  // Supervisor.
  const inApp: WayIn = {
    signIn: async ({ home }, signal) => studioSignIn(homeURL(home), signal),
    pick: async () => pickHome(await savedHomes(), "studio"),
    askAddress: (home) => manualAddress(home, "studio"),
    mcpProxy: studioMcp(process.env, trusted),
  };
  // A computer can be anywhere, and so can its homes.
  const onComputer: WayIn = {
    signIn: saved.signIn,
    pick: async () => pickHome(await savedHomes(), "desktop", discover),
    askAddress: (home) => manualAddress(home, "desktop"),
    place: saved.place,
    send: homeFetch,
    getPast,
    async recognise(remote, how) {
      await saved.recognise(remote, how);
      // Who signed in just now has enough to look at.
      if (!how.login) offerAddress.later(remote);
    },
    discoverHomes: discover,
    mcpProxy: desktopMcp,
    registerTerminal,
    connected: (remote, connected) =>
      void offerJoin(remote, connected, {
        context,
        homes,
        versions,
        twin: saved.twin,
        keepBoth: (from, into) => keepBoth(from, into),
        prove: proveNow,
        revoke: saved.revokeJoined,
      }).catch(() => undefined),
  };
  const {
    disconnect,
    depart,
    forgetVersions,
    hideVersions,
    keepBoth,
    connect,
    current,
  } = register(context, {
    ...(inStudio ? inApp : onComputer),
    desktop: true,
    inStudio,
    versions,
    savedHomes,
    savedSignOut: (remote) => signOutForRemote(deps, remote),
    renameHome: (home) => renameSavedHome(deps, home),
    tellSharedName: (home, others) => homes.tellSharedName(home, others),
    socket: desktopSocket,
    registerHandoff: inStudio ? registerStudioHandoff : registerHandoff,
    probe: probeWebSocket,
    mayResume: saved.mayResume,
    refresh: saved.renew,
    studio,
    studioFlow: studioFlow(process.env, trusted),
  });

  const deps: ConnectionDeps = {
    homes,
    ui: connectionUI,
    revoke: saved.revokeSaved,
    confirmNetwork: saved.confirmNetwork,
    disconnect,
    depart,
    clearPins: (home: string) => clearHomePins(context, home),
    async forgetVersions(home) {
      await forgetVersions(home);
      // Also what did not move yet of the homes that became part of it.
      const parts = Object.entries(joined()).filter(
        ([, into]) => into === home,
      );
      await Promise.allSettled(
        parts.flatMap(([from]) => [
          versions.forget(from),
          clearHomePins(context, from),
        ]),
      );
      await forgetJoined(context.globalState, home);
    },
    current,
    connect,
    suggestions: saved.suggestions,
    prove: proveOrExplain,
    getPast,
  };
  const offerAddress = addressOffer(deps);
  void finishJoins({
    context,
    homes,
    versions,
    revoke: saved.revokeJoined,
  }).catch(() => undefined);
  context.subscriptions.push(
    offerAddress,
    followJoins(context, () => current()?.home, keepBoth),
    commands.registerCommand("spook.signOut", () => signOutHome(deps)),
    commands.registerCommand("spook.manageHomes", () =>
      asking(manageHomes(deps)),
    ),
  );
}
