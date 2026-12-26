import { env, type TextDocument, type Uri, workspace } from "vscode";

import type { Away } from "../connection/away.ts";
import type { Remote } from "../connection/session.ts";
import type { Draft } from "./drafts/draft.ts";
import { type HomeData, homeData, watchHome } from "./home/home-data.ts";
import { draftCatalog } from "./scripts/draft-catalog.ts";

export type HomeChange = {
  // The home that is connected now.
  remote?: Remote;
  // The home that dropped out. What it showed stays on the screen.
  away?: Away;
  // What the connected home can tell about itself.
  data?: HomeData;
  // The address of the one or the other.
  home?: string;
  // The home from before the change dropped out, or came back.
  sameHome: boolean;
};

// What a feature wants to hear about the home. Whoever keeps anything about a
// home belongs in each one that fits.
export type HomeFollower = {
  // The person typing signed out or chose another home. Nothing of the one that
  // goes may stay.
  leave?(home?: string): void;
  // A home connected, dropped out, or was left.
  changeHome?(change: HomeChange): void;
  // The same, after every follower had `changeHome`. By now Home Assistant is
  // asked to tell what happens there.
  homeChanged?(change: HomeChange): void;
  // Home Assistant is done starting. Integrations add what they have one by
  // one, so what was read before this is likely incomplete.
  homeStarted?(remote: Remote): void;
  // Something happened in the home, by the name of its event.
  heard?(type: string, event: unknown): void;
  // This window saved something. `script` tells that it was a script, and those
  // are actions as well.
  saved?(script: boolean): void;
};

// The home this window works with.
export class LiveHome {
  private readonly lookup: (uri: Uri) => Draft | undefined;
  private followers: readonly HomeFollower[] = [];
  private connected?: Remote;
  private lost?: Away;
  private known?: HomeData;
  // The same, with the scripts as they are in the open drafts.
  private withDrafts?: HomeData;
  private stopWatching?: () => void;
  private visit = 0;

  constructor(lookup: (uri: Uri) => Draft | undefined) {
    this.lookup = lookup;
  }

  // Functions of their own, as a feature gets only the ones it needs.
  readonly current = () => this.connected;
  readonly away = () => this.lost;
  readonly data = () => this.known;

  readonly dataFor = (doc: TextDocument) => {
    if (this.connected && this.lookup(doc.uri)?.home === this.connected.home)
      return this.withDrafts;
  };

  // Signing out, another account or another home starts a new visit. What a
  // message still holds from the one before is not to be used any more.
  readonly sameVisit = () => {
    const from = this.visit;
    return () => from === this.visit;
  };

  // They hear everything in this order.
  follow(followers: readonly HomeFollower[]) {
    this.followers = followers;
  }

  update(remote?: Remote, lost?: Away) {
    // Only the retry moved on. Everything on screen stepped back already.
    if (lost && lost.home === this.lost?.home) {
      this.lost = lost;
      return;
    }
    if (remote && remote === this.connected) return this.started(remote);

    const previous = (this.connected ?? this.lost)?.home;
    const home = (remote ?? lost)?.home;
    const sameHome = previous === home;
    this.lost = lost;
    if (!sameHome) {
      this.visit++;
      for (const follower of this.followers) follower.leave?.(previous);
    }

    this.stopListening();
    this.connected = remote;
    this.known = undefined;
    this.withDrafts = undefined;
    if (remote) this.read(remote);

    const change = { remote, away: lost, data: this.known, home, sameHome };
    for (const follower of this.followers) follower.changeHome?.(change);
    if (remote) this.listen(remote);
    for (const follower of this.followers) follower.homeChanged?.(change);
  }

  saved(script: boolean) {
    if (script) this.known?.invalidateActions();
    for (const follower of this.followers) follower.saved?.(script);
  }

  dispose() {
    this.stopListening();
    this.known = undefined;
    this.withDrafts = undefined;
  }

  private read({ home, client }: Remote) {
    this.known = homeData(client, client.result.capabilities, env.language);
    this.withDrafts = draftCatalog(
      this.known,
      home,
      () => workspace.textDocuments,
      this.lookup,
    );
  }

  private listen(remote: Remote) {
    if (!this.known) return;
    this.stopWatching = watchHome(remote.client, this.known, (type, event) => {
      if (this.connected !== remote) return;
      for (const follower of this.followers) follower.heard?.(type, event);
    });
  }

  private stopListening() {
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.known?.platforms.dispose();
  }

  private started(remote: Remote) {
    this.known?.invalidateTargets();
    this.known?.invalidateActions();
    this.known?.dashboard.invalidate();
    for (const follower of this.followers) follower.homeStarted?.(remote);
  }
}
