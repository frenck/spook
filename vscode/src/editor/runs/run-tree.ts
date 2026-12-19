import type { Remote } from "../../connection/session.ts";
import { documentCategories } from "../workspace/document-categories.ts";
import {
  explorerFolders,
  type ExplorerCategory,
  type ExplorerFile,
} from "../workspace/explorer-model.ts";
import type { RunMatch } from "./run-matches.ts";
import { runs } from "./trace-data.ts";

export type RecordingRow = { file: ExplorerFile; match: RunMatch };
export type RunNode =
  ExplorerCategory | ExplorerFile | RecordingRow | { message: string };

export async function automationRoots(remote: Remote) {
  const [folder] = await explorerFolders(
    remote,
    documentCategories(remote, "automation"),
    "automation",
  );
  if (folder.unavailable) throw new Error("Could not load automations.");
  return [...folder.categories, ...folder.children];
}

// Only expanded automations request history. An entity ID is not a trace key.
export async function recentRuns(file: ExplorerFile): Promise<RunNode[]> {
  const { remote, ref, traceKey: key } = file;
  if (!key)
    return [{ message: "An automation ID is required to record runs." }];
  const raw = await remote.client
    .request("trace/list", { domain: "automation", item_id: key })
    .catch(() => undefined);
  if (!Array.isArray(raw))
    return [{ message: "Could not load runs. Refresh to retry." }];
  const history = runs(raw, "automation", key);
  if (!history.length) return [{ message: "No recorded runs" }];
  return history.slice(0, 25).map((run) => ({
    file,
    match: { domain: "automation", id: ref.id, key, run },
  }));
}
