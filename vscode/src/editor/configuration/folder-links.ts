import {
  commands,
  type ExtensionContext,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import { studioHome } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import type { Unready } from "../../connection/status-bar.ts";
import { t } from "../../i18n.ts";
import { isStudioFolder, studioPath } from "../operations/home-folder.ts";
import {
  configurationHome,
  configurationScheme,
} from "../workspace/home-workspace.ts";
import { isConfigurationFolder, linkOffer, offlineKey } from "./link-offer.ts";
import type { ConfigurationProjects } from "./workspace.ts";

type Operation = "link" | "unlink" | "resume";

export type LinkHost = {
  current: () => Remote | undefined;
  // Lets the person choose and connect to a home.
  select: () => Promise<Remote | undefined>;
  connectLinked: (home: string) => Promise<Remote | undefined>;
  // A home that answers, but has no Spook running.
  unready: () => Unready | undefined;
  inStudio: boolean;
  // A folder got another home, or none.
  changed: () => void;
};

// VS Code hands out the folder of the app the way it was opened, so also with a
// slash at the end. What is kept about it counts for both.
const ownFolder = ["file://" + studioPath, "file://" + studioPath + "/"];
// A no to its home is kept under the first of these, and the second one can be
// from before that.
const ownKeys = ownFolder.map(offlineKey);

// Which home a configuration folder belongs to, and the commands to change it.
export class FolderLinks {
  readonly offer: ReturnType<typeof linkOffer>;
  private readonly context: ExtensionContext;
  private readonly projects: ConfigurationProjects;
  private readonly host: LinkHost;

  constructor(
    context: ExtensionContext,
    projects: ConfigurationProjects,
    host: LinkHost,
  ) {
    this.context = context;
    this.projects = projects;
    this.host = host;
    this.offer = linkOffer(
      context,
      (folder) => !!this.homeOf(folder) || this.isOffline(folder),
      (folder) => this.configure("link", folder),
    );
  }

  // Keep the choice outside versioned workspace settings. A checkout must
  // never decide which home's data is available in its editors.
  homeOf(folder: WorkspaceFolder) {
    if (folder.uri.scheme === configurationScheme)
      return configurationHome(this.context, folder.uri)?.home;

    const chosen = this.chosen(folder);
    if (!this.isOwn(folder)) return chosen;
    if (chosen && chosen !== studioHome) return chosen;

    // In Studio Code Server, the folder of its own home is that home already.
    // There is nothing to ask, only a person who does not want it.
    return this.isOffline(folder) ? undefined : studioHome;
  }

  // A no to the home of the app holds in every workspace with its folder. One
  // that was only kept with this workspace counts until the person linked the
  // folder here again.
  private isOffline(folder: WorkspaceFolder) {
    if (!this.isOwn(folder)) return false;

    const { globalState, workspaceState } = this.context;
    const linkedHere = this.chosen(folder);
    return ownKeys.some(
      (key) => globalState.get(key) || (!linkedHere && workspaceState.get(key)),
    );
  }

  // Where the link of a folder is kept, the way it is opened now first.
  private linkKeys(folder: WorkspaceFolder) {
    const uri = folder.uri.toString();
    const uris = new Set([uri, ...(this.isOwn(folder) ? ownFolder : [])]);
    return [...uris].map((uri) => "spook.configurationHome:" + uri);
  }

  // The home that a person linked this folder to.
  private chosen(folder: WorkspaceFolder) {
    return this.linkKeys(folder)
      .map((key) => this.context.workspaceState.get<string>(key))
      .find(Boolean);
  }

  private isOwn(folder: WorkspaceFolder) {
    return isStudioFolder(folder, this.host.inStudio);
  }

  async configure(operation: Operation, requested?: WorkspaceFolder) {
    if (!workspace.isTrusted) return askForTrust();
    const folder = requested ?? (await this.chooseFolder(operation));
    if (!folder || !(await isConfigurationFolder(folder))) return;
    this.offer.suppress(folder);
    await this[operation](folder, this.homeOf(folder));
  }

  // Commands also work with an empty editor group or a multi-root workspace.
  private async chooseFolder(operation: Operation) {
    const isPaused = (folder: WorkspaceFolder) =>
      this.homeOf(folder) !== this.host.current()?.home;
    const doc = window.activeTextEditor?.document;
    const source = doc && (await this.projects.get(doc));
    if (
      source?.current() &&
      (operation === "link" || this.homeOf(source.folder)) &&
      (operation !== "resume" || isPaused(source.folder))
    )
      return source.folder;

    // The configuration folder of a home belongs to that home already.
    const folders = (workspace.workspaceFolders ?? []).filter(
      (folder) => folder.uri.scheme !== configurationScheme,
    );
    const valid = await Promise.all(folders.map(isConfigurationFolder));
    const choices = folders.flatMap((folder, i) => {
      const home = this.homeOf(folder);
      if (!valid[i] || (!home && operation !== "link")) return [];
      return [
        {
          label: folder.name,
          description: home ? homeName(home) : t("Local YAML"),
          detail: folder.uri.toString(true),
          folder,
        },
      ];
    });
    if (!choices.length)
      throw new Error(
        operation === "link"
          ? t("Open a workspace folder with configuration.yaml at its root.")
          : t("No configuration folder is linked to Home Assistant."),
      );

    if (operation === "resume") {
      const paused = choices.filter((item) => isPaused(item.folder));
      if (paused.length === 1) return paused[0].folder;
    }
    if (choices.length === 1) return choices[0].folder;
    const picked = await window.showQuickPick(choices, {
      title: t("Select a Home Assistant configuration folder"),
      matchOnDescription: true,
      matchOnDetail: true,
    });
    return picked?.folder;
  }

  // The folder or its link can change while a question is open.
  private async checkUnchanged(folder: WorkspaceFolder, home?: string) {
    if (!(await isConfigurationFolder(folder)) || this.homeOf(folder) !== home)
      throw new Error(t("The configuration or its link changed. Try again."));
  }

  private async resume(folder: WorkspaceFolder, home?: string) {
    const { current, connectLinked } = this.host;
    if (!home || current()?.home === home) {
      void window.showInformationMessage(
        home
          ? t("Already connected to {0}", homeName(home))
          : t("Link this folder first."),
      );
      return;
    }

    const answer = await window.showInformationMessage(
      t("Connect to {0} for {1}?", homeName(home), folder.name),
      {
        modal: true,
        detail: current()
          ? t(
              "This switches the active home for this window. Other folder links stay in place.",
            )
          : t("Resume live suggestions and checks for this folder."),
      },
      t("Connect"),
    );
    if (!answer) return;
    await this.checkUnchanged(folder, home);
    await connectLinked(home);
  }

  private async unlink(folder: WorkspaceFolder, home?: string) {
    const { name } = folder;
    if (!home) {
      void window.showInformationMessage(
        t("{0} is not linked to Home Assistant.", name),
      );
      return;
    }

    const unlink = { title: t("Unlink Folder") };
    const answer = await window.showInformationMessage(
      t("Unlink {0} from {1}?", name, homeName(home)),
      {
        modal: true,
        detail: [
          folder.uri.toString(true),
          t(
            "Stop live suggestions, hovers and checks in this folder. Your connection and files stay unchanged.",
          ),
        ].join("\n\n"),
      },
      unlink,
    );
    if (answer !== unlink) return;
    await this.checkUnchanged(folder, home);
    // Without this, it would be linked again right away.
    if (this.isOwn(folder))
      await this.context.globalState.update(ownKeys[0], true);
    await this.save(folder, undefined);
  }

  private async link(folder: WorkspaceFolder, previous?: string) {
    const { current, select } = this.host;
    const { name } = folder;
    const previousName = previous && homeName(previous);
    const another = { title: t("Choose Another Home…") };
    let remote = current();
    if (remote && previous === remote.home) {
      const answer = await window.showInformationMessage(
        t("{0} is already linked to {1}.", name, homeName(remote)),
        another,
      );
      if (answer !== another) return;
      remote = undefined;
    }

    const link = { title: t("Link Folder") };
    let answer: typeof link | undefined;
    do {
      if (!remote) {
        await this.checkUnchanged(folder, previous);
        remote = await select();
        if (!remote || remote.home === previous) return;
        await this.checkUnchanged(folder, previous);
      }
      answer = await window.showInformationMessage(
        t("Link {0} to {1}?", name, homeName(remote)),
        { modal: true, detail: linkDetail(folder, previousName) },
        link,
        another,
      );
      if (answer === another) remote = undefined;
    } while (!remote);
    if (answer !== link) return;

    await this.checkUnchanged(folder, previous);
    if (current() !== remote)
      throw new Error(t("The connection changed. Try again."));
    // The no was about this home, so linking another one leaves it alone.
    if (this.isOwn(folder) && remote.home === studioHome)
      for (const key of ownKeys)
        await this.context.globalState.update(key, undefined);
    await this.save(folder, remote.home);
  }

  private async save(folder: WorkspaceFolder, home: string | undefined) {
    const { workspaceState } = this.context;
    const [key, ...others] = this.linkKeys(folder);
    await workspaceState.update(key, home);
    for (const other of others) await workspaceState.update(other, undefined);
    this.host.changed();
  }
}

async function askForTrust() {
  const manage = t("Manage Workspace Trust");
  const choice = await window.showInformationMessage(
    t(
      "Spook needs a trusted folder to follow configuration includes. If you trust this folder, enable workspace trust and run the command again.",
    ),
    manage,
  );
  if (choice) await commands.executeCommand("workbench.trust.manage");
}

function linkDetail(folder: WorkspaceFolder, previous?: string) {
  return [
    folder.uri.toString(true),
    previous && t("Replaces the link to {0}.", previous),
    t(
      "You get suggestions, entity states and checks from this home. For that, Spook sends the automation, script or template you work on to this home when you open or change it, also before you save. Turn off {0} to stop the checks. Set {1} to off to stop the live results. Saving still writes to your files.",
      "spook.checks.askHome",
      "spook.live.feedback",
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
}
