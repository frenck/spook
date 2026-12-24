import type { ExtensionContext } from "vscode";
import { t } from "../../i18n.ts";
import { entityWatches } from "../explore/tree/watch.ts";
import { templatePins } from "../watch/storage.ts";
import { recentDocuments } from "./recent.ts";

type Storage = Pick<ExtensionContext, "globalState" | "secrets">;

// What somebody chose for two homes, on the way to being one home. It says
// what does not fit, and nothing changes until all of it does.
export async function pinsThatDoNotFit(
  { globalState, secrets }: Storage,
  from: string,
  into: string,
) {
  const [pins, entities, templates] = await Promise.all([
    recentDocuments({ globalState }).tooMany(from, into),
    entityWatches(globalState).tooMany(from, into),
    templatePins(secrets).tooMany(from, into),
  ]);
  return [
    pins && t("Together they have {0} more pinned items than fit.", pins),
    entities && t("Together they watch {0} more entities than fit.", entities),
    templates &&
      t("Together they watch {0} more templates than fit.", templates),
  ].filter((problem) => typeof problem === "string");
}

// Adds to the home that stays. What the other one had is cleared with it.
export async function joinPins(
  { globalState, secrets }: Storage,
  from: string,
  into: string,
) {
  await recentDocuments({ globalState }).adopt(from, into);
  await entityWatches(globalState).adopt(from, into);
  await templatePins(secrets).adopt(from, into);
}
