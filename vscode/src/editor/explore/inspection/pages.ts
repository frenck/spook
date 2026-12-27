import type { Remote } from "../../../connection/session.ts";
import type { Catalog, Leaf } from "../tree/inventory.ts";
import {
  type Identity,
  LivePage,
  type PageActions,
  type Subject,
} from "./live-page.ts";

// The open pages of entities and devices, one for each.
export function livePages(
  current: () => Remote | undefined,
  actions: PageActions,
) {
  const pages = new Map<string, LivePage>();

  // Both say whether there is a page to look at now.
  function entity(remote: Remote, leaf: Leaf) {
    return show(remote, { kind: "entity", target: leaf, leaves: [leaf] });
  }

  function device(remote: Remote, target: Identity, leaves: Leaf[]) {
    return show(remote, { kind: "device", target, leaves });
  }

  function show(remote: Remote, subject: Subject) {
    const { kind, target, leaves } = subject;
    const key = kind + ":" + target.id;
    const open = pages.get(key);
    if (open?.remote === remote) {
      if (current() === remote) open.update(target, leaves);
      open.panel.reveal();
      return true;
    }
    if (current() !== remote) return false;

    const listed = () => pages.get(key) === page;
    const page = new LivePage(
      {
        current,
        listed,
        openEntity: entity,
        closed() {
          if (listed()) pages.delete(key);
        },
      },
      remote,
      subject,
      actions,
    );
    pages.set(key, page);
    return true;
  }

  return {
    entity,
    device,

    // A page waits for a home that dropped out. After signing out or in another
    // home it closes at once.
    changeHome(next?: Remote, away?: string) {
      for (const page of [...pages.values()])
        if (page.remote.home === (next?.home ?? away)) page.reconnect(next);
        else page.panel.dispose();
    },

    hasOpen: () => pages.size > 0,

    refresh(catalog: Catalog) {
      for (const page of pages.values()) page.refresh(catalog);
    },

    dispose() {
      for (const { panel } of [...pages.values()]) panel.dispose();
    },
  };
}
