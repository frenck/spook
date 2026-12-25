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
import { ownContract } from "./connection/controller.ts";
import { homeURL, studioHome } from "./connection/home.ts";
import {
  homeName,
  knowJoinedHomes,
  knowSavedHomes,
} from "./connection/home-name.ts";
import {
  forgetJoined,
  joinedHomes,
  moveWorkspaceLinks,
} from "./connection/joined.ts";
import type { SessionWatch } from "./connection/session.ts";
import { connectHome } from "./connection/session.ts";
import {
  type ConnectionDeps,
  manageHomes,
  renameSavedHome,
  signOutForRemote,
  signOutHome,
} from "./desktop/connections/manage.ts";
import { connectionUI } from "./desktop/connections/ui.ts";
import { probeWebSocket } from "./desktop/diagnosis.ts";
import { discover } from "./desktop/discovery.ts";
import { registerHandoff } from "./desktop/handoff/receiver.ts";
import { Homes, sessionKey } from "./desktop/homes.ts";
import { finishJoins, offerJoin } from "./desktop/join.ts";
import { desktopMcp } from "./desktop/mcp-proxy.ts";
import { pickHome } from "./desktop/picker.ts";
import { prove } from "./desktop/proof.ts";
import { sessionWatch } from "./desktop/session-watch.ts";
import { savedSignIn } from "./desktop/sign-in.ts";
import { desktopSocket } from "./desktop/socket.ts";
import { studioConnection, studioFlow, studioHost } from "./desktop/studio.ts";
import { studioSignIn } from "./desktop/studio-sign-in.ts";
import { registerTerminal } from "./desktop/terminal/profile.ts";
import { beside, versionFiles } from "./desktop/version-files.ts";
import { memoryVersions } from "./editor/drafts/history/memory-store.ts";
import { clearHomePins } from "./editor/workspace/clear-pins.ts";
import { register } from "./extension.ts";
import { t } from "./i18n.ts";

const proveNow: ConnectionDeps["prove"] = (address, { refreshToken }) =>
  prove(address, refreshToken, AbortSignal.timeout(10_000));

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
  moveWorkspaceLinks(context.workspaceState, joined());

  // Another window can save, rename or forget a home as well.
  // Answers can come in another order than the questions.
  let asked = 0;
  let known = 0;
  async function readNames() {
    const turn = ++asked;
    const list = await homes.list().catch(() => undefined);
    if (!list || turn < known) return;
    known = turn;
    knowSavedHomes(list);
  }
  void readNames();
  context.subscriptions.push(
    context.secrets.onDidChange(({ key }) => {
      if (key === sessionKey) void readNames();
    }),
  );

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
          version: context.extension.packageJSON.version,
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
  const {
    disconnect,
    depart,
    forgetVersions,
    hideVersions,
    keepBoth,
    connect,
    current,
  } = register(context, {
    desktop: true,
    versions,
    savedSignOut(remote) {
      return signOutForRemote(deps, remote);
    },
    renameHome: (home) => renameSavedHome(deps, home),
    tellSharedName: (home, others) => homes.tellSharedName(home, others),
    socket: desktopSocket,
    registerHandoff,
    mcpProxy: inStudio ? undefined : desktopMcp,
    registerTerminal: inStudio ? undefined : registerTerminal,
    probe: probeWebSocket,
    place: inStudio ? undefined : saved.place,
    signIn: inStudio
      ? async ({ home }, signal) => studioSignIn(homeURL(home), signal)
      : saved.signIn,
    recognise: inStudio ? undefined : saved.recognise,
    connected: inStudio
      ? undefined
      : (remote, connected) =>
          void offerJoin(remote, connected, {
            context,
            homes,
            versions,
            twin: saved.twin,
            keepBoth: (from, into) => keepBoth(from, into),
            prove: proveNow,
            revoke: saved.revokeJoined,
          }).catch(() => undefined),
    discoverHomes: inStudio ? undefined : discover,
    savedHomes,
    pick: async () =>
      pickHome(
        await savedHomes(),
        inStudio ? "studio" : "desktop",
        inStudio ? undefined : discover,
      ),
    mayResume: saved.mayResume,
    inStudio,
    askAddress: (home) => manualAddress(home, inStudio ? "studio" : "desktop"),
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
    prove: proveNow,
  };
  void finishJoins({
    context,
    homes,
    versions,
    revoke: saved.revokeJoined,
  }).catch(() => undefined);
  context.subscriptions.push(
    followJoins(context, () => current()?.home, keepBoth),
    commands.registerCommand("spook.signOut", () => signOutHome(deps)),
    commands.registerCommand("spook.manageHomes", () => manageHomes(deps)),
  );
}

// Another window can join the home of this one with another home. What this
// window has of it finds its new place when it starts again.
function followJoins(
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
  return {
    dispose() {
      clearTimeout(timer);
      listener.dispose();
    },
  };
}
