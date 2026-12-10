import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LANGUAGE, setUp } from "./home-assistant";

export default async function globalSetup(): Promise<void> {
  // A turn a stopped run never gave back, see `takesTurns` in shots.spec.ts.
  const here = dirname(fileURLToPath(import.meta.url));
  rmSync(join(here, ".state", "turn"), { recursive: true, force: true });

  await setUp(LANGUAGE);
}
