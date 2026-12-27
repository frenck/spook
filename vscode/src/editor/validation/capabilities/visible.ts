import type { TextDocument } from "vscode";

import type { Remote } from "../../../connection/session.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { watchCapabilities } from "./watch.ts";

export function visibleCapabilities(
  current: () => Remote | undefined,
  visible: () => Set<TextDocument>,
  refresh: () => void,
) {
  const sources = new Map<
    TextDocument,
    { data: HomeData; entities: Entity[] }
  >();
  const watcher = watchCapabilities(() => {
    for (const data of new Set([...sources.values()].map((item) => item.data)))
      data.invalidateEntities();
    refresh();
  });

  function sync() {
    const docs = visible();
    const entities: Entity[] = [];
    for (const [doc, source] of sources) {
      if (doc.isClosed || !docs.has(doc)) sources.delete(doc);
      else entities.push(...source.entities);
    }
    watcher.follow(current(), entities);
  }

  return {
    sync,
    set(doc: TextDocument, data?: HomeData, entities?: Entity[]) {
      if (data && entities?.length) sources.set(doc, { data, entities });
      else if (!sources.delete(doc)) return;
      sync();
    },
    reset() {
      sources.clear();
      watcher.follow(undefined, []);
    },
    dispose: watcher.dispose,
  };
}
