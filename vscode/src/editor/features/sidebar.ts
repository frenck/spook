import type { Remote } from "../../connection/session.ts";
import { registerActionBrowser } from "../actions/action-browser.ts";
import { folderOf } from "../configuration/workspace.ts";
import { showGeneratedDashboard } from "../dashboards/dashboard-browser.ts";
import { registerIconExplorer } from "../icons/icon-explorer.ts";
import type { HomeFollower } from "../live-home.ts";
import { folderOfHome } from "../operations/home-folder.ts";
import { registerOperations } from "../operations/operations.ts";
import { registerRecentRuns } from "../runs/recent-runs.ts";
import { registerExplorer } from "../workspace/home-explorer.ts";
import type { registerExplore } from "./explore.ts";
import type { registerItems } from "./items.ts";
import type { registerRuns } from "./runs.ts";
import type { Shared } from "./shared.ts";
import type { registerYaml } from "./yaml.ts";

type Groups = {
  items: ReturnType<typeof registerItems>;
  runs: ReturnType<typeof registerRuns>;
  yaml: ReturnType<typeof registerYaml>;
};

// The lists in the sidebar with what is in the home, and the commands above
// them that check, reload and restart it.
export function registerSidebar(
  {
    context,
    home: { current, away, data },
    files: { lookup, mounted },
    projects,
    linked,
    recent,
    opening: { openReference, openSelection },
    sources: { resolveSource },
    inStudio,
  }: Shared,
  { items, runs, yaml }: Groups,
  explore: () => ReturnType<typeof registerExplore>,
) {
  const updateTree = registerExplorer(context, {
    lookup,
    store: recent,
    open: (remote, ref, preview) =>
      openReference(remote, ref, { reveal: { preview } }),
    move: items.move,
    watchDocument: (remote, id) => explore().entities.addWatch(remote, id),
    showGenerated: (remote, id) => showGeneratedDashboard(remote, id, current),
    inspectScene: (remote, id) =>
      explore().entities.inspectReference(remote, id),
    async openSceneFile(remote, ref, file, preview) {
      await openSelection({ home: remote.home, ref, file }, undefined, preview);
    },
  });
  const updateRuns = registerRecentRuns(
    context,
    current,
    (id) => explore().entities.nameOf(id),
    runs.editItem,
    runs.recordings.open,
    runs.keepMore,
  );
  const actions = registerActionBrowser(
    context,
    resolveSource,
    yaml.yaml.refreshActions,
  );
  const icons = registerIconExplorer(context, resolveSource);
  const operations = registerOperations(
    context,
    current,
    (remote: Remote) => explore().diagnostics.showLogs(remote),
    async (doc) => {
      const folder = folderOf(doc.uri);
      if (!folder || !linked.linked(folder)) return;
      const source = await projects.get(doc);
      if (source)
        return {
          ...source,
          current: () => source.current() && linked.linked(source.folder),
        };
    },
    away,
    {
      folder: (uri) => folderOfHome(uri, current(), linked.linked, !!inStudio),
      project: projects.forFolder,
    },
  );

  function refreshExplorer() {
    const lost = away();
    updateTree(current(), data()?.icons, lost);
    updateRuns(lost);
    mounted.update(current());
  }

  const follower: HomeFollower = {
    changeHome({ remote, away: lost, data: known }) {
      operations.changeHome(remote, lost);
      refreshExplorer();
      actions.connect(remote, known, lost);
      // The icons are the same with or without a connection.
      if (!lost) void icons.connect(remote, known);
    },
    homeStarted() {
      refreshExplorer();
      actions.refresh();
    },
    heard(type) {
      if (type !== "service_registered" && type !== "service_removed") return;
      actions.refresh();
      operations.servicesChanged();
    },
    saved(script) {
      if (script) actions.refresh();
      refreshExplorer();
    },
  };

  return { follower, refreshExplorer };
}
