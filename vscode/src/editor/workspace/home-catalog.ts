import type { Remote } from "../../connection/session.ts";
import { can } from "../../protocol/capabilities.ts";
import { listenTo } from "../../protocol/events.ts";
import { categoryFolders } from "./categories/folders.ts";
import {
  canReadCategories,
  documentCategories,
} from "./document-categories.ts";
import {
  affectsCategories,
  applyExplorerStates,
  explorerFiles,
  type ExplorerFolder,
  explorerFolders,
  type ExplorerStates,
  subscribeExplorerStates,
} from "./explorer-model.ts";

type CatalogNews = {
  // What the home has now, or nothing when it could not be read.
  read: (folders: ExplorerFolder[] | undefined) => void;
  // What automations and scripts are doing. The same files are still there.
  moved: (states: ExplorerStates) => void;
};

async function loadCategories(remote: Remote) {
  // Without the names of the categories, every file is still in the list.
  const [assignments, automation, script] = await Promise.all([
    documentCategories(remote),
    categoryFolders(remote, "automation").catch(() => []),
    categoryFolders(remote, "script").catch(() => []),
  ]);
  return { assignments, folders: { automation, script } };
}

// Reads which documents a home has, and keeps up with it for as long as the
// sidebar is on the screen and the home is there.
export class HomeCatalog {
  private readonly news: CatalogNews;
  private remote: Remote | undefined;
  private stopWatching: (() => void) | undefined;
  private categories: ReturnType<typeof loadCategories> | undefined;
  // A state packet may arrive after get_states but before the other catalog
  // requests resolve. Replay it onto that result before anything shows it.
  private pendingStates: ExplorerStates | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private revision: number;

  constructor(news: CatalogNews) {
    this.news = news;
    this.revision = 0;
  }

  get watching() {
    return !!this.remote;
  }

  watch(remote: Remote) {
    if (!this.remote) {
      this.remote = remote;
      this.stopWatching = this.listen(remote);
    }
    void this.refresh();
  }

  stop() {
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.remote = undefined;
    this.categories = undefined;
    this.pendingStates = undefined;
    clearTimeout(this.timer);
    this.revision++;
  }

  // Also asks for the categories again.
  reload() {
    this.categories = undefined;
    return this.refresh();
  }

  private async refresh() {
    clearTimeout(this.timer);
    const { remote } = this;
    const revision = ++this.revision;
    if (!remote) return;

    const states: ExplorerStates = new Map();
    this.pendingStates = states;
    let folders: ExplorerFolder[] | undefined;
    try {
      this.categories ??= loadCategories(remote);
      folders = await explorerFolders(
        remote,
        this.categories.then(({ assignments }) => assignments),
        undefined,
        this.categories.then((categories) => categories.folders),
        true,
      );
    } catch {
      // The sidebar says that this home could not be read.
    }
    if (this.revision !== revision) return;

    if (folders) applyExplorerStates(explorerFiles(folders), states);
    this.pendingStates = undefined;
    this.news.read(folders);
  }

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), 400);
  }

  private listen(remote: Remote) {
    let stopped = false;
    const events = ["lovelace_updated"];
    if (can(remote, "dashboard.sources")) events.push("panels_updated");
    const labels = can(remote, "editor.change_labels");
    const groups = canReadCategories(remote);
    if (groups) events.push("category_registry_updated");
    if (labels) events.push("label_registry_updated");
    if (groups || labels) events.push("entity_registry_updated");

    const stopListening = listenTo(remote.client, events, (type, event) => {
      if (stopped) return;
      const ofCategories =
        type === "category_registry_updated" ||
        type === "entity_registry_updated";
      if (ofCategories) {
        if (!affectsCategories(type, event)) return;
        this.categories = undefined;
      }
      // What is being read now is already old.
      this.revision++;
      this.schedule();
    });
    // Without these, the rows say what they were doing at the last refresh.
    const states = subscribeExplorerStates(
      remote,
      () => !stopped,
      () => this.schedule(),
      (news) => this.moved(news),
    ).catch(() => undefined);

    return () => {
      stopped = true;
      stopListening();
      void states.then((stop) => stop?.());
    };
  }

  private moved(states: ExplorerStates) {
    if (this.pendingStates)
      for (const [id, news] of states)
        this.pendingStates.set(id, { ...this.pendingStates.get(id), ...news });
    this.news.moved(states);
  }
}
