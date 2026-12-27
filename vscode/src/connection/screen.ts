import type { Disposable } from "vscode";

import { setContext } from "../context-key.ts";
import type { HomeWorkspace } from "../editor/workspace/home-workspace.ts";
import { note } from "../log.ts";
import { can, type Capability } from "../protocol/capabilities.ts";
import type { Away } from "./away.ts";
import { connectionFacts } from "./details/problem.ts";
import { studioHome } from "./home.ts";
import { onHomeNames } from "./home-name.ts";
import type { Remote } from "./session.ts";
import type { connectionStatus, Unready } from "./status-bar.ts";

// What a menu or a button can offer, and what the Spook of the home has to know
// for that.
const abilities: Record<string, Capability[]> = {
  "spook.canFindEntityRuns": ["entity.runs"],
  "spook.canAskWhy": ["entity.why"],
  "spook.canAskWhyNot": ["automation.why_not"],
  "spook.canTry": ["editor.dry_run"],
  "spook.canRunNow": ["editor.dry_run", "editor.run_now"],
  "spook.canFindHome": ["editor.find"],
  "spook.canCategorize": ["editor.change_category"],
  "spook.canEditCategory": ["editor.edit_category"],
  "spook.canChangeDashboardIcon": ["dashboard.icon"],
  "spook.canChangeIcon": ["editor.change_icon"],
  "spook.canLabel": ["editor.change_labels"],
};

type Show = (remote?: Remote, away?: Away) => void;

type Parts = {
  folder: HomeWorkspace | undefined;
  status: ReturnType<typeof connectionStatus>;
  // Both say how the connection is, so they hear of every new try as well.
  updateDetails: Show;
  updateWelcome: Show;
  // Everything about YAML. It sorts out by itself what is new.
  updateDocuments: Show;
  // The first home of this window is there.
  arrived: (remote: Remote) => void;
  // What only cares which home it is.
  changeHome: (remote?: Remote) => void;
};

// Shows how the connection is: in the status bar, in the panels, and in what the
// menus of VS Code have to offer.
export class ConnectionScreen implements Disposable {
  private readonly parts: Parts;
  private readonly names: Disposable;
  private remote?: Remote;
  private lost?: Away;
  private noSpook?: Unready;
  private hadHome = false;

  constructor(parts: Parts) {
    this.parts = parts;
    this.names = onHomeNames(() =>
      parts.status.show(this.remote, this.lost, this.noSpook),
    );
  }

  get away() {
    return this.lost;
  }

  get unready() {
    return this.noSpook;
  }

  update(remote?: Remote, away?: Away, unready?: Unready) {
    const { folder, status, updateDetails, updateWelcome, updateDocuments } =
      this.parts;
    this.noSpook = unready;
    status.show(remote, away, unready);
    void setContext("spook.reconnecting", !!away && away.state !== "stopped");
    void setContext(
      "spook.notAnswering",
      away?.state === "unanswered" || away?.state === "stopped",
    );
    // Only the Supervisor has apps, and with those a terminal. Without a
    // connection this is not known, and the terminal waits for one by itself.
    void setContext(
      "spook.noHomeTerminal",
      !!remote && !(remote.supervisor && remote.home === folder?.home),
    );
    updateDetails(remote, away);
    updateWelcome(remote, away);

    // Trying again, or finishing the start, moves nothing else on the screen.
    const waiting = !remote && away && (this.lost || away.since === undefined);
    const started = remote && remote === this.remote;
    const moves = !waiting && !started;
    if (moves) this.log(remote, away);
    this.remote = remote;
    this.lost = away;
    if (moves) this.show(remote, away);
    else updateDocuments(remote, away);
  }

  dispose() {
    this.names.dispose();
    this.parts.status.item.dispose();
  }

  private show(remote?: Remote, away?: Away) {
    const { folder, arrived, changeHome, updateDocuments } = this.parts;
    if (remote && !this.hadHome) {
      this.hadHome = true;
      arrived(remote);
    }

    void setContext(
      "spook.workspace",
      !!folder && remote?.home === folder.home,
    );
    // Studio Code Server has the folder itself, so it needs no other way to it.
    void setContext("spook.folderIsLocal", remote?.home === studioHome);
    if (remote) void setContext("spook.panelAvailable", true);
    for (const [key, needed] of Object.entries(abilities))
      void setContext(
        key,
        needed.every((capability) => can(remote, capability)),
      );

    changeHome(remote);
    updateDocuments(remote, away);
    void setContext("spook.connected", !!remote);
    // What a home showed stays until a goodbye, so its views do too.
    void setContext("spook.hasHome", !!(remote || away));
  }

  // A drop is noted where its reason is known.
  private log(remote?: Remote, away?: Away) {
    if (remote) note("connected", connectionFacts(remote));
    else if (!away && (this.remote || this.lost)) note("disconnected", {});
  }
}
