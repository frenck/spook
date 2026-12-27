import type { Memento } from "vscode";

// All global state of an extension is one value to VS Code. A write from a
// moment ago that comes back takes the place of all of it, and what was changed
// since is gone. By the time VS Code wrote it down, everything before it is
// back too. So look then, and change it again when it is not there.
export async function writeDown<T>(
  state: Pick<Memento, "get" | "update">,
  key: string,
  change: (now: T | undefined) => T,
) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const next = change(state.get<T>(key));
    await state.update(key, next);
    if (JSON.stringify(state.get(key)) === JSON.stringify(next)) return;
  }
  throw new Error("VS Code did not keep a change");
}
