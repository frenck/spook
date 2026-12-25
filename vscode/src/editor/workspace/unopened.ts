import { openDocument } from "../open-document.ts";

const patience = 10_000;

type Waiting = { timer: ReturnType<typeof setTimeout>; id: string };

// VS Code reads the bytes before it tells us a document opened. A search
// preview or a filesystem consumer may never open a document at all. What was
// read for one of those is dropped after a while.
export function unopenedFiles(drop: (key: string, id: string) => void) {
  const waiting = new Map<string, Waiting>();

  function opened(key: string) {
    clearTimeout(waiting.get(key)?.timer);
    waiting.delete(key);
  }

  function add(key: string, id: string) {
    opened(key);
    const timer = setTimeout(() => {
      waiting.delete(key);
      if (!openDocument(key)) drop(key, id);
    }, patience);
    waiting.set(key, { timer, id });
  }

  return {
    add,
    opened,
    readAgain(key: string) {
      const known = waiting.get(key);
      if (known) add(key, known.id);
    },
    clear() {
      for (const { timer } of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}
