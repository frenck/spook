import type { HomeData } from "../home/home-data.ts";
import { scriptIdentities } from "../scripts/identities.ts";

// A rename can change which script owns a launch while local files are read.
// Capture one snapshot per navigation and recheck it before returning locations.
export function scriptLookup(
  live: () => Promise<HomeData | undefined>,
  current: () => boolean,
) {
  let home: HomeData | undefined;
  let identities: ReturnType<typeof scriptIdentities> | undefined;
  let started = false;
  let failed = false;
  // Null is no answer, which is another thing than no home.
  async function sameHome() {
    return current() && (await live().catch(() => null)) === home && current();
  }
  return {
    get home() {
      return home;
    },
    async read() {
      if (!current()) return;
      started = true;
      const linked = await live().catch(() => null);
      if (linked === null) {
        failed = true;
        return;
      }
      home = linked;
      if (!home?.supportsScriptIdentities || !current()) return;
      identities = await home.scripts().catch(() => undefined);
      // A failed registry request must never redirect an entity to a
      // same-named action. Direct calls still work with an empty mapping.
      if (current()) return identities ?? scriptIdentities([]);
    },
    async valid() {
      if (!current() || failed) return false;
      if (!started) return true;
      if (!(await sameHome())) return false;
      if (!home || !identities) return current();
      return (
        (await home.scripts().catch(() => undefined)) === identities &&
        sameHome()
      );
    },
  };
}
