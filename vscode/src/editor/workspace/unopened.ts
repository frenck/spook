import { openDocument } from "../open-document.ts";

const patience = 10_000;

// VS Code reads the bytes before it tells us a document opened. A search
// preview or a filesystem consumer may never open a document at all. What was
// read for one of those is dropped after a while.
export function unopenedFiles(drop: (key: string) => void) {
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();

  function opened(key: string) {
    clearTimeout(waiting.get(key));
    waiting.delete(key);
  }

  function add(key: string) {
    opened(key);
    const timer = setTimeout(() => {
      waiting.delete(key);
      if (!openDocument(key)) drop(key);
    }, patience);
    waiting.set(key, timer);
  }

  return {
    add,
    opened,
    readAgain(key: string) {
      if (waiting.has(key)) add(key);
    },
    clear() {
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}
