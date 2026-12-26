import { Disposable, window, workspace } from "vscode";

import type { FolderConnection } from "./folder-connection.ts";
import type { FolderEntries } from "./folder-entries.ts";

const pollEvery = 10_000;
// A home that needs long for its folders gets more rest in between.
const rest = 20;

// Looks for changes in the home, for as long as VS Code watches the folder and
// the person has this window in front of them.
export class FolderPolling {
  private readonly connection: FolderConnection;
  private readonly entries: FolderEntries;
  // Without a watch there are no questions.
  private readonly watches: Set<object>;
  private focused: boolean;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private polling: boolean;

  constructor(connection: FolderConnection, entries: FolderEntries) {
    this.connection = connection;
    this.entries = entries;
    this.watches = new Set();
    this.focused = window.state.focused;
    this.polling = false;
  }

  watch() {
    const watching = {};
    this.watches.add(watching);
    if (this.watches.size === 1) this.schedule();
    return new Disposable(() => {
      this.watches.delete(watching);
      if (!this.watches.size) this.stop();
    });
  }

  windowFocused(focused: boolean) {
    if (this.focused === focused) return;
    this.focused = focused;
    // A person who comes back wants to see how it is now.
    this.schedule(0);
  }

  schedule(delay = pollEvery) {
    this.stop();
    const watched =
      this.focused &&
      this.watches.size > 0 &&
      workspace.isTrusted &&
      !!this.connection.remote;
    if (watched && !this.polling)
      this.timer = setTimeout(() => void this.poll(), delay);
  }

  stop() {
    clearTimeout(this.timer);
  }

  dispose() {
    this.stop();
    this.watches.clear();
  }

  private async poll() {
    const started = Date.now();
    this.polling = true;
    try {
      await this.entries.lookAgain();
    } catch {
      // No answer does not mean that something is gone.
    } finally {
      this.polling = false;
      this.schedule(Math.max(pollEvery, (Date.now() - started) * rest));
    }
  }
}
