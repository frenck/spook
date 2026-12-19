import type { LocalDraft } from "../../drafts/restore.ts";

type Result = { found: LocalDraft[]; unreadable: boolean };

export function monitorDrafts(
  read: () => Promise<{ found: LocalDraft[]; unreadable: boolean | number }>,
  publish: (result: Result) => void,
) {
  let shown = false;
  let disposed = false;
  let reading = false;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function load() {
    if (reading || !shown || disposed) return;
    reading = true;
    const version = revision;
    let result: Result;
    try {
      const { found, unreadable } = await read();
      result = { found, unreadable: !!unreadable };
    } catch {
      result = { found: [], unreadable: true };
    }
    reading = false;
    if (version === revision) publish(result);
    // If the debounce expired during this read, catch up once.
    else if (timer === undefined) void load();
  }

  function schedule(debounce = false) {
    revision++;
    clearTimeout(timer);
    timer = undefined;
    if (!shown || disposed) return;
    if (debounce)
      timer = setTimeout(() => {
        timer = undefined;
        void load();
      }, 200);
    else void load();
  }

  return {
    refresh: () => schedule(),
    changed: () => schedule(true),
    visible(show: boolean) {
      if (shown === show || disposed) return;
      shown = show;
      schedule();
    },
    dispose() {
      disposed = true;
      schedule();
    },
  };
}
