import type { HomeData } from "../home/home-data.ts";

// A rename can change which script owns a launch while local files are read.
// Capture one snapshot per navigation and recheck it before returning locations.
export function scriptLookup(
  live: () => Promise<HomeData | undefined>,
  current: () => boolean,
) {
  let home: HomeData | undefined;
  let identities: Awaited<ReturnType<HomeData["scripts"]>> | undefined;
  return {
    async read() {
      if (!current()) return;
      home = await live().catch(() => undefined);
      if (!home?.supportsScriptIdentities || !current()) return;
      identities = await home.scripts().catch(() => undefined);
      if (current()) return identities;
    },
    async valid() {
      if (!current()) return false;
      if (!home || !identities) return true;
      return (
        (await live().catch(() => undefined)) === home &&
        current() &&
        (await home.scripts().catch(() => undefined)) === identities &&
        current() &&
        (await live().catch(() => undefined)) === home &&
        current()
      );
    },
  };
}
