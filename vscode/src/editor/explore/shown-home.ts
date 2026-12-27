import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { tellAway } from "../away-notice.ts";

// The home that Devices and Entities, Watch and their pages show.
export class ShownHome {
  readonly current: () => Remote | undefined;
  away?: Away;
  // While the home is away, this is still the connection that filled the views.
  private shown?: Remote;

  constructor(current: () => Remote | undefined) {
    this.current = current;
  }

  known() {
    return this.current() ?? this.shown;
  }

  // The address of the home, also when it just went away.
  connect(remote?: Remote, lost?: Away) {
    const home = (remote ?? lost)?.home;
    this.away = lost;
    if (remote || this.shown?.home !== home) this.shown = remote;
    return home;
  }

  async tellAway() {
    if (this.away) await tellAway(this.away);
  }
}
