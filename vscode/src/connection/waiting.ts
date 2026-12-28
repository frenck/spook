import { window } from "vscode";

import { t } from "../i18n.ts";
import { pause } from "../pause.ts";
import type { EditorClient } from "../protocol/client.ts";
import {
  type SetupIssue,
  setupIssue,
  type SetupRequired,
} from "../protocol/setup.ts";
import { connectingNotice } from "./connecting.ts";
import { nameForSpook } from "./home-name.ts";

// Reading about Spook, installing it and a restart all fit in here.
const patience = 30 * 60_000;
// Asking takes two small requests over a connection that is open anyway, and
// leaves nothing in the log of the home.
const lookEvery = 3000;
// Without that connection, the home is most likely restarting.
const connectEvery = 10_000;

export type Wait = ReturnType<typeof waitForSpook>;

// The person went to Home Assistant, because of `issue`. This window finds out
// by itself when they are done there.
export function waitForSpook(
  home: string,
  issue: SetupIssue,
  signal: AbortSignal,
  cancel: () => void,
) {
  const until = Date.now() + patience;
  const lasts = () => !signal.aborted && Date.now() < until;

  // Whether there is still something to wait for, over there.
  function isUpToThem(found: SetupRequired) {
    if (found.issue === "missing" || found.starting) return true;
    // An update only counts after a restart, which ends this connection.
    if (found.issue === "outdated") return issue === "outdated";
    if (found.issue !== "unconfigured") return false;
    // Many set it up right after installing it, also in Home Assistant. So the
    // question about that waits until they look at this window again.
    return issue !== "missing" || !window.state.focused;
  }

  return {
    notice: connectingNotice(
      t("Waiting until Spook is ready on {0}…", nameForSpook(home)),
      cancel,
    ),
    lasts,
    goesOnWith: (found: SetupRequired) => lasts() && isUpToThem(found),
    // Over a connection that is open, until there is something to do here.
    async untilTheyAreDone(
      request: EditorClient["request"],
      seen: (issue: SetupIssue) => void,
    ) {
      while (lasts()) {
        const found = await setupIssue(request);
        if (found && !signal.aborted) seen(found.issue);
        if (!found || !isUpToThem(found)) return;
        await pause(lookEvery, signal);
      }
    },
    untilNextConnection: () => pause(connectEvery, signal),
  };
}
