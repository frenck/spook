import type { Memento } from "vscode";
import { mapping } from "../../protocol/values.ts";
import type { DocumentRef } from "../drafts/draft.ts";

const limit = 10;

function reference(value: unknown): DocumentRef | undefined {
  if (!mapping(value)) return;
  const { kind, id } = value;
  if (typeof id !== "string") return;
  if (kind === "dashboard" && /^[a-z0-9_-]+$/.test(id)) return { kind, id };
  if (kind === "automation" && /^automation\.[a-z0-9_]+$/.test(id))
    return { kind, id };
  if (kind === "script" && /^script\.[a-z0-9_]+$/.test(id)) return { kind, id };
  return;
}

export function recentDocuments({
  globalState,
}: {
  globalState: Pick<Memento, "get" | "update">;
}) {
  const key = (home: string) => "spook.recentDocuments:" + home;
  let writes = Promise.resolve();

  function list(home: string): DocumentRef[] {
    const stored = globalState.get<unknown>(key(home));
    if (!Array.isArray(stored)) return [];
    const result: DocumentRef[] = [];
    for (const value of stored) {
      const ref = reference(value);
      if (
        ref &&
        !result.some((item) => item.kind === ref.kind && item.id === ref.id)
      )
        result.push(ref);
      if (result.length === limit) break;
    }
    return result;
  }

  function record(home: string, document: DocumentRef) {
    // A caller may pass a richer object. Never persist its other fields.
    const ref = reference(document);
    if (!ref) return Promise.resolve();
    writes = writes
      .then(async () => {
        const others = list(home).filter(
          (item) => item.kind !== ref.kind || item.id !== ref.id,
        );
        await globalState.update(key(home), [ref, ...others].slice(0, limit));
      })
      .catch(() => {
        // Remembering an item is optional. Opening its document has already succeeded.
      });
    return writes;
  }

  return { record, list };
}
