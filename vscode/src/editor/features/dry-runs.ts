import { tellAway } from "../away-notice.ts";
import { registerTry } from "../dry-run/command.ts";
import type { HomeFollower } from "../live-home.ts";
import { registerAutomationSimulation } from "../simulation/simulation.ts";
import { registerSummary } from "../summary/above.ts";
import type { Shared } from "./shared.ts";

// What an automation or a script would do, without doing it.
export function registerDryRuns({
  context,
  home: { current, away, data },
  files: { lookup },
  projects,
  linked,
}: Shared) {
  const updateSimulation = registerAutomationSimulation(context, {
    current,
    lookup,
    source: projects.get,
  });
  const differences = registerSummary();
  const tryNow = registerTry(current, data, {
    lookup,
    resolve: linked.resolve,
  });
  context.subscriptions.push(differences, tryNow);

  // Asked from the summary above a difference.
  const tryCompared: typeof tryNow.compare = async (doc, suggested) => {
    const lost = away();
    if (lost) return tellAway(lost);
    await tryNow.compare(doc, suggested);
  };

  const follower: HomeFollower = {
    changeHome({ remote, home, sameHome }) {
      differences.changeHome(sameHome);
      updateSimulation(home);
      tryNow.changeHome(remote, home);
    },
  };

  return { follower, differences, tryCompared };
}
