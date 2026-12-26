import type { Diagnostic, languages, Uri } from "vscode";

import type { CalmProblems } from "../validation/calm/calm-problems.ts";

type Host = Pick<typeof languages, "getDiagnostics" | "onDidChangeDiagnostics">;

// Another YAML provider may show the original parser message.
export const originalMessages = new WeakMap<Diagnostic, string>();

function signature(issue: Diagnostic, message = issue.message) {
  const { line, character } = issue.range.start;
  return JSON.stringify([line, character, issue.severity, message]);
}

// YAML providers can report the same parser error over different end ranges.
// Keep our original findings so removing the other provider restores them
// without parsing again or requesting Home Assistant data.
export function syntaxProblems(
  host: Host,
  collection: Pick<CalmProblems, "set" | "delete" | "clear" | "dispose">,
) {
  const tracked = new Map<
    string,
    { all: Diagnostic[]; shown?: Diagnostic[] }
  >();
  function refresh(uri: Uri) {
    const entry = tracked.get(uri.toString());
    if (!entry) return;
    const external = new Set(
      host
        .getDiagnostics(uri)
        .filter((item) => item.source && item.source !== "Spook")
        .map((item) => signature(item)),
    );
    const visible = entry.all.filter(
      (item) =>
        item.code !== "yaml.syntax" ||
        (!external.has(signature(item)) &&
          !external.has(signature(item, originalMessages.get(item)))),
    );
    // A write to this collection also raises onDidChangeDiagnostics.
    if (
      entry.shown &&
      visible.length === entry.shown.length &&
      visible.every((item, i) => item === entry.shown?.[i])
    )
      return;
    entry.shown = visible;
    collection.set(uri, visible);
  }
  const listener = host.onDidChangeDiagnostics?.(({ uris }) => {
    if (tracked.size) for (const uri of uris) refresh(uri);
  });
  return {
    set(uri: Uri, all: Diagnostic[]) {
      const key = uri.toString();
      if (listener && all.some((item) => item.code === "yaml.syntax")) {
        tracked.set(key, { all });
        refresh(uri);
      } else {
        tracked.delete(key);
        collection.set(uri, all);
      }
    },
    delete(uri: Uri) {
      tracked.delete(uri.toString());
      collection.delete(uri);
    },
    clear() {
      tracked.clear();
      collection.clear();
    },
    dispose() {
      listener?.dispose();
      tracked.clear();
      collection.dispose();
    },
  };
}
