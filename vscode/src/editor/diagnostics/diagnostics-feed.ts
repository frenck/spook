import { env } from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { listenTo } from "../../protocol/events.ts";
import { loadDiagnostics, loadLogs, loadRepairs } from "./diagnostics-data.ts";
import type { Snapshot } from "./diagnostics-model.ts";

const watchedEvents = ["repairs_issue_registry_updated", "system_log_event"];
// A burst of log events becomes one refresh.
const refreshDelay = 2000;

// The view that shows what the feed reads.
type Reader = {
  readonly remote: Remote | undefined;
  readonly away: Away | undefined;
  readonly visible: boolean;
  onLoading(): void;
  onSnapshot(): Promise<void>;
};

// Reads the repairs and the logs of the home, and again when it says that one
// of them changed. Only while the view is on screen.
export class DiagnosticsFeed {
  snapshot: Snapshot | undefined;
  // Only the first time. A refresh keeps the rows that are there.
  loading = false;
  // Another number means that a newer refresh started, or that this one no
  // longer matters.
  revision = 0;

  private readonly reader: Reader;
  private readonly changed = new Set<keyof Snapshot>();
  private refreshing = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopListening: (() => void) | undefined;

  constructor(reader: Reader) {
    this.reader = reader;
  }

  get listening() {
    return !!this.stopListening;
  }

  start(remote: Remote) {
    this.stopListening ??= listenTo(remote.client, watchedEvents, (type) => {
      if (remote !== this.reader.remote || !this.reader.visible) return;
      this.changed.add(type === "system_log_event" ? "logs" : "repairs");
      this.timer ??= setTimeout(() => this.refreshChanged(), refreshDelay);
    });
    void this.refresh();
  }

  // Also drops the answer that is still on its way.
  stop() {
    this.stopListening?.();
    this.stopListening = undefined;
    this.clearTimer();
    this.changed.clear();
    this.refreshing = false;
    this.loading = false;
    this.revision++;
  }

  async refresh(onlyChanged = false) {
    this.clearTimer();
    const { remote, away, visible } = this.reader;
    if (!remote || away || !visible) return;

    const revision = ++this.revision;
    if (!this.snapshot) {
      this.loading = true;
      this.reader.onLoading();
    }
    this.refreshing = true;
    const [changed] =
      onlyChanged && this.changed.size === 1 ? this.changed : [];
    this.changed.clear();
    const snapshot = await this.read(remote, changed);
    // A newer refresh, a hidden view or another home owns the tree now.
    if (revision !== this.revision || remote !== this.reader.remote) return;

    this.refreshing = false;
    this.loading = false;
    this.snapshot = snapshot;
    if (!this.timer) this.refreshChanged();
    await this.reader.onSnapshot();
  }

  private async read(
    { client }: Remote,
    changed: keyof Snapshot | undefined,
  ): Promise<Snapshot> {
    const { snapshot } = this;
    if (snapshot && changed === "logs")
      return { ...snapshot, logs: await loadLogs(client) };
    if (snapshot && changed === "repairs")
      return { ...snapshot, repairs: await loadRepairs(client, env.language) };
    return loadDiagnostics(client, env.language);
  }

  private refreshChanged() {
    this.timer = undefined;
    // Keep the current answer usable even if events outpace the server.
    if (!this.refreshing && this.changed.size) void this.refresh(true);
  }

  private clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
