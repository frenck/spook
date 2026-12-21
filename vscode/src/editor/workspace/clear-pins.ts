import { t } from "../../i18n.ts";
import type { ExtensionContext } from "vscode";
import { clearEntityWatches } from "../explore/tree/watch.ts";
import { templatePins } from "../watch/storage.ts";
import { recentDocuments } from "./recent.ts";

// Each store queues its clear behind pending writes. Keep the departure
// guard until all three queues settle, even if one store is unavailable.
export async function clearHomePins(context: ExtensionContext, home: string) {
  const results = await Promise.allSettled([
    recentDocuments(context).clearPins(home),
    clearEntityWatches(context.globalState, home),
    templatePins(context.secrets).clear(home),
  ]);
  if (results.some((result) => result.status === "rejected"))
    throw new Error(t("Could not clear pinned documents or saved watches."));
}
