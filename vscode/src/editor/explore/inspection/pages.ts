import { env, type WebviewPanel, window } from "vscode";

import type { Destination } from "../../../connection/entity-link.ts";
import { homeName, onHomeNames } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { locale, momentText, t } from "../../../i18n.ts";
import { ghostFolder } from "../../../pages/ghost.ts";
import { mapping } from "../../../protocol/values.ts";
import { domainName } from "../../home/domain-names.ts";
import { followEntities, type LiveEntities } from "../../home/entity-feed.ts";
import type { HomeData } from "../../home/home-data.ts";
import { targetCard } from "../../hover/hover-card.ts";
import type { inventory, Leaf } from "../tree/inventory.ts";
import { display } from "./attributes.ts";
import { liveAttributes } from "./live-attributes.ts";
import { memberIcons } from "./member-icons.ts";
import { page } from "./page.ts";
import { pageTimeline } from "./page-timeline.ts";
import type { Usage } from "./usage.ts";
import { usageSearch } from "./usage-search.ts";

function details(leaf: Leaf) {
  const card = targetCard("entity", leaf, leaf.entity);
  return [
    ["Device", leaf.deviceName],
    ["Area", leaf.areaName],
    ["Floor", leaf.floorName],
    [
      "Integration",
      leaf.integrations
        ?.map((id) => domainName(id, leaf.domainTitles))
        .join(", "),
    ],
    ["Range", card.limits],
    ...(card.facts ?? []).map(({ label, value }) => [label, value]),
    [
      "Last changed",
      card.changed && new Date(card.changed).toLocaleString(locale),
    ],
    [
      "Last updated",
      card.updated && new Date(card.updated).toLocaleString(locale),
    ],
  ].filter((row) => row[1]);
}

function subscribedIds(leaves: Leaf[]) {
  return leaves.filter((leaf) => !leaf.disabled).map((leaf) => leaf.id);
}

type Identity = Pick<Leaf, "name" | "id" | "areaName" | "floorName">;
type Catalog = ReturnType<typeof inventory>;
type OpenPage = {
  remote: Remote;
  panel: WebviewPanel;
  update: (next: Identity, members: Leaf[]) => void;
  refresh: (catalog: Catalog) => void;
  reconnect: (remote?: Remote) => void;
};
type PageAction = (remote: Remote, id: string) => Promise<unknown>;
export function livePages(
  current: () => Remote | undefined,
  actions: {
    definition: PageAction;
    reveal: (id: string) => Promise<unknown>;
    folders: () => boolean;
    runs: PageAction;
    local: PageAction;
  },
  openInHome: (remote: Remote, kind: Destination, id: string) => Promise<void>,
  copy: (id: string) => Promise<unknown>,
  evidence: (
    remote: Remote,
    ref: Usage["ref"],
    target: { kind: "entity" | "device"; id: string },
    direct: boolean,
  ) => Promise<void>,
  tools: {
    data?: () => HomeData | undefined;
    watchChanges: (listener: () => void) => { dispose(): void };
    watched: (id: string) => boolean;
    toggle: PageAction;
    graph: PageAction;
    device: PageAction;
  },
) {
  const panels = new Map<string, OpenPage>();

  // What the buttons on the page of one entity open.
  async function entityAction(remote: Remote, leaf: Leaf, action: unknown) {
    if (action === "device" && leaf.device)
      return tools.device(remote, leaf.device);
    if (
      action === "helper" &&
      leaf.source === "helper" &&
      leaf.entity?.editable === true
    )
      return openInHome(remote, "helper", leaf.id);
    if (action === "graph") return tools.graph(remote, leaf.id);
    if (action === "reveal") return actions.reveal(leaf.id);
    if (
      action === "definition" &&
      (leaf.source !== "helper" || leaf.entity?.editable === false)
    )
      return actions.definition(remote, leaf.id);
    if (action === "local" && actions.folders())
      return actions.local(remote, leaf.id);
    if (action === "runs") return actions.runs(remote, leaf.id);
  }

  function show(
    remote: Remote,
    target: Identity,
    leaves: Leaf[],
    device: boolean,
  ) {
    const type = device ? "spook.deviceDetails" : "spook.entityDetails";
    const key = type + ":" + target.id;
    const existing = panels.get(key);
    if (existing?.remote === remote) {
      if (current() === remote) existing.update(target, leaves);
      existing.panel.reveal();
      return true;
    }
    if (current() !== remote) return false;
    const title = display(target.name);
    const panel = window.createWebviewPanel(
      type,
      title,
      window.activeTextEditor?.viewColumn ?? 1,
      {
        enableScripts: true,
        enableCommandUris: false,
        localResourceRoots: ghostFolder(),
      },
    );
    panels.set(key, { remote, panel, update, refresh, reconnect });

    // The connection dropped. The page keeps what it had and waits.
    let offline = false;
    // Until when the states on the page were known to be right.
    let seen: number | undefined;
    let missing = false;
    const present = () => panels.get(key)?.panel === panel;
    const valid = () => current() === remote && present();
    const visible = () => valid() && panel.visible;
    const post = (message: object) => void panel.webview.postMessage(message);

    let ids = subscribedIds(leaves);
    let status = "";
    let running = false;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let states: LiveEntities = new Map();
    const attributes = liveAttributes(target.id);
    // The other tab says where it is used.
    let overview = true;

    const icons = () =>
      memberIcons(tools.data?.(), (icons) => {
        if (visible()) post({ icons });
      });
    let updateIcons = icons();
    const usage = usageSearch(target.id, device, {
      data: () => tools.data?.(),
      visible,
      post,
    });

    const timeline = pageTimeline(target.id, {
      visible,
      loaded: () => render(),
      moved() {
        if (!visible() || !overview) return;
        const history = plot();
        if (history) post({ history });
      },
    });

    function plot() {
      return timeline.plot({
        live: status === "Live",
        offline,
        seen,
        unit: states.get(target.id)?.unit ?? leaves[0]?.entity?.unit,
      });
    }

    function latest(leaf: Leaf) {
      // Without a time of its own, an older state is not shown offline.
      return states.has(leaf.id) || offline
        ? { ...leaf, entity: states.get(leaf.id) }
        : leaf;
    }

    function statusText() {
      if (missing && !offline)
        return t(
          "Home Assistant no longer knows {0}.",
          device ? display(target.name) : target.id,
        );
      const older =
        status !== "Live" && seen && states.size
          ? t("States from {0}", momentText(seen))
          : "";
      const connection = offline ? "Disconnected" : status;
      return offline || older
        ? [t(connection), older].filter(Boolean).join(" · ")
        : connection;
    }

    let watched = false;

    function render() {
      clearTimeout(timer);
      timer = undefined;
      if (!panel.visible || !(offline ? present() : valid())) return;
      if (device && !offline) void updateIcons(leaves.map(latest));
      watched = !device && tools.watched(target.id);
      const values = leaves.map((leaf) =>
        display(targetCard("entity", leaf, latest(leaf).entity).value ?? ""),
      );
      post({
        home: homeName(remote),
        status: statusText(),
        offline,
        values,
        device: !device && !!leaves[0].device,
        editable: !device && latest(leaves[0]).entity?.editable,
        watched,
        hasState: !device && !!latest(leaves[0]).entity,
        hours: timeline.hours(),
        ...(overview &&
          !device && {
            attributes: attributes.rows(),
            history: plot(),
            rows: details(latest(leaves[0])),
          }),
      });
    }

    function pause() {
      running = false;
      clearTimeout(timer);
      timer = undefined;
      stop?.();
      stop = undefined;
      if (status === "Live") {
        seen = Date.now();
        status = "";
      }
      updateIcons.reset();
      usage.cancel();
      timeline.pause();
    }

    function forget() {
      states = new Map();
      attributes.clear();
      timeline.clear();
      usage.forget();
      seen = undefined;
    }

    function start() {
      running = true;
      timeline.clear();
      status = ids.length ? "Connecting…" : "";
      render();
      if (!device) void timeline.load(remote, states.get(target.id));
      stop = followEntities(
        remote.client,
        ids,
        (live, event) => {
          if (!visible()) return;
          // The first event replaces everything from before.
          if (states !== live) {
            states = live;
            attributes.clear();
          }
          if (!device) {
            attributes.update(event);
            timeline.capture(states.get(target.id));
          }
          if (status !== "Live") timeline.redraw();
          status = "Live";
          timer ??= setTimeout(render, 100);
        },
        () => {
          if (!visible()) return;
          status = "Live updates unavailable";
          render();
        },
      );
    }

    function showTab(next: boolean) {
      if (overview === next) return;
      overview = next;
      if (!overview) timeline.stopClock();
      else if ((running || offline) && !device) {
        timeline.redraw();
        render();
      }
    }

    // The page was loaded, for the first time or again, and starts empty.
    function ready() {
      if (offline) {
        usage.show();
        timeline.redraw();
        render();
        return;
      }
      void usage.search(remote);
      updateIcons.reset();
      if (running) {
        timeline.redraw();
        render();
      } else start();
    }

    async function run(action: unknown) {
      if (!panel.visible || !(offline ? present() : valid())) return;
      if (action === "overview-tab" || action === "usage-tab")
        return showTab(action === "overview-tab");
      if (action === "ready" || action === "ready-usage") {
        overview = action === "ready";
        return ready();
      }
      if (action === "copy") return copy(target.id);
      if (action === "template" && !device)
        return env.clipboard.writeText(
          "{{ states(" + JSON.stringify(target.id) + ") }}",
        );
      if (action === "state" && !device) {
        const { entity } = latest(leaves[0]);
        if (entity) await env.clipboard.writeText(entity.state);
        return;
      }
      if (mapping(action) && !device) {
        const template = attributes.template(action.attribute);
        if (template) return env.clipboard.writeText(template);
      }

      // Everything else asks the home for something.
      if (!offline) return askHome(action);
    }

    async function askHome(action: unknown) {
      if (action === "home")
        return openInHome(remote, device ? "device" : "entity", target.id);
      if (action === "usage") return usage.search(remote);
      if (mapping(action)) {
        const item = usage.item(action.index, action.version);
        if (item)
          return evidence(
            remote,
            item.ref,
            { kind: device ? "device" : "entity", id: target.id },
            true,
          );
        const { hours } = action;
        if (!device && typeof hours === "number" && [1, 3, 24].includes(hours))
          return timeline.load(remote, states.get(target.id), hours);
        return;
      }
      if (device) {
        if (
          typeof action === "number" &&
          Number.isInteger(action) &&
          leaves[action]
        )
          entity(remote, latest(leaves[action]));
        return;
      }
      if (action === "watch") {
        await tools.toggle(remote, target.id);
        render();
        return;
      }
      return entityAction(remote, latest(leaves[0]), action);
    }

    const watch = device
      ? undefined
      : tools.watchChanges(() => {
          if (running && visible() && watched !== tools.watched(target.id))
            render();
        });
    const names = onHomeNames(render);
    panel.onDidDispose(() => {
      names.dispose();
      watch?.dispose();
      pause();
      if (panels.get(key)?.panel === panel) panels.delete(key);
    });
    panel.onDidChangeViewState(() => {
      if (!panel.visible) pause();
      else if (valid() && !running) start();
    });
    panel.webview.onDidReceiveMessage(
      (action: unknown) =>
        void run(action).catch(() => {
          if (valid())
            void window.showErrorMessage(
              t("Could not complete the action on {0}.", homeName(remote)),
            );
        }),
    );

    // Not in the list can mean removed, or not loaded yet after a restart.
    // Say it, and leave closing the tab to whoever opened it.
    function refresh(catalog: Catalog) {
      // Integrations add their entities one by one while the home starts.
      if (!valid() || remote.starting) return;
      const details = device && catalog.deviceDetails(target.id);
      const leaf = device ? undefined : catalog.entities.get(target.id);
      const known = !!details || !!leaf;
      const changed = known === missing;
      missing = !known;
      if (details) update(details.target, details.leaves);
      else if (leaf) update(leaf, [leaf]);
      if (changed) render();
    }

    function reconnect(next?: Remote) {
      if (next === remote || (!next && offline)) return;
      pause();
      if (!next) {
        offline = true;
        if (usage.searching() && panel.visible) usage.show();
        render();
        return;
      }

      remote = next;
      offline = false;
      updateIcons = icons();
      panels.set(key, { remote, panel, update, refresh, reconnect });
      if (!panel.visible) return;
      start();
      if (usage.incomplete()) void usage.search(remote);
    }

    function update(next: Identity, members: Leaf[]) {
      const changed =
        target.name !== next.name ||
        target.floorName !== next.floorName ||
        target.areaName !== next.areaName ||
        leaves.length !== members.length ||
        leaves.some((leaf, i) => {
          const member = members[i];
          return (
            leaf.id !== member.id ||
            leaf.name !== member.name ||
            leaf.disabled !== member.disabled ||
            leaf.device !== member.device ||
            leaf.deviceName !== member.deviceName ||
            leaf.source !== member.source
          );
        });
      target = next;
      leaves = members;
      if (!changed) return;
      // Retire the old feed before replacing the indexed rows. The new
      // webview sends ready once its DOM can receive the fresh snapshot.
      pause();
      forget();
      ids = subscribedIds(leaves);
      panel.title = display(target.name);
      loadPage();
    }

    function loadPage() {
      panel.webview.html = page(
        homeName(remote),
        display(target.name),
        target.id,
        leaves,
        device,
        actions.folders(),
        [target.floorName, target.areaName].filter(Boolean).join(" › "),
        panel.webview,
      );
    }

    loadPage();
    return true;
  }
  // Both say whether there is a page to look at now.
  function entity(remote: Remote, leaf: Leaf) {
    return show(remote, leaf, [leaf], false);
  }
  // A page waits for a home that dropped out. After signing out or in another
  // home it closes at once.
  function changeHome(next?: Remote, away?: string) {
    for (const { panel, remote, reconnect } of [...panels.values()])
      if (remote.home === (next?.home ?? away)) reconnect(next);
      else panel.dispose();
  }
  return {
    entity,
    device: (remote: Remote, target: Identity, leaves: Leaf[]) =>
      show(remote, target, leaves, true),
    changeHome,
    hasOpen: () => panels.size > 0,
    refresh(catalog: Catalog) {
      for (const open of panels.values()) open.refresh(catalog);
    },
    dispose() {
      for (const { panel } of [...panels.values()]) panel.dispose();
    },
  };
}
