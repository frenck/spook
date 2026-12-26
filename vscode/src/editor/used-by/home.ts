import type { Remote } from "../../connection/session.ts";
import { messageOf } from "../../protocol/values.ts";

type Entry = {
  value?: unknown;
  // Why the last question got no answer. The answer before it is kept.
  problem?: string;
  stale: boolean;
  wanted: boolean;
  task?: Promise<void>;
};

export type Answer<T> = {
  value?: T;
  problem?: string;
  reading: boolean;
};

// Asks the home once, keeps the answer in memory, and asks again when
// something changed there. A connection that drops takes nothing away: only
// another home does.
export function homeReader(changed: () => void) {
  const entries = new Map<string, Entry>();
  let remote: Remote | undefined;
  let home: string | undefined;
  // One question at a time. A list of scripts must not keep a home busy.
  let line: Promise<void> = Promise.resolve();

  function ask<T>(
    entry: Entry,
    from: Remote,
    question: (remote: Remote) => Promise<T>,
  ) {
    entry.stale = false;
    entry.problem = undefined;
    const task: Promise<void> = line.then(async () => {
      if (remote !== from) return;
      try {
        const value = await question(from);
        if (remote !== from) return;
        entry.value = value;
      } catch (error) {
        if (remote !== from) return;
        entry.problem = messageOf(error, String(error));
      } finally {
        if (entry.task === task) {
          entry.task = undefined;
          if (remote !== from) entry.stale = true;
          changed();
        }
      }
    });
    entry.task = line = task;
  }

  return {
    get home() {
      return home;
    },
    get connected() {
      return !!remote;
    },
    // What is known now. Asks the home when it is connected.
    read<T>(key: string, question: (remote: Remote) => Promise<T>): Answer<T> {
      let entry = entries.get(key);
      if (!entry) {
        entry = { stale: true, wanted: true };
        entries.set(key, entry);
      }
      entry.wanted = true;
      if (remote && entry.stale && !entry.task) ask(entry, remote, question);
      return {
        value: entry.value as T | undefined,
        problem: entry.problem,
        reading: !!entry.task,
      };
    },
    known: (key: string) => entries.get(key)?.value !== undefined,
    // Something changed in the home. An answer that was not read since the last
    // change is not worth another question.
    refresh() {
      for (const [key, entry] of entries) {
        if (!entry.wanted) entries.delete(key);
        else entry.stale = true;
        entry.wanted = false;
      }
    },
    async settled() {
      await line;
    },
    changeHome(next: Remote | undefined, id: string | undefined) {
      if (id !== home) entries.clear();
      home = id;
      remote = next;
      for (const entry of entries.values()) {
        entry.stale = true;
        entry.task = undefined;
      }
    },
  };
}

export type HomeReader = ReturnType<typeof homeReader>;
