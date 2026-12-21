import { locale, t } from "../../../i18n.ts";
import type { Destination } from "../../../connection/entity-link.ts";
import { env, window, type WebviewPanel } from "vscode";
import type { Remote } from "../../../connection/session.ts";
import { domainName } from "../../home/domain-names.ts";
import type { Entity } from "../../home/entities.ts";
import { entityFeed } from "../../home/entity-feed.ts";
import { targetCard } from "../../hover/hover-card.ts";
import type { Leaf, inventory } from "../tree/inventory.ts";
import { display } from "./attributes.ts";
import { chartStates, liveHistory } from "./history.ts";
import { liveAttributes } from "./live-attributes.ts";
import { usedIn, type Usage } from "./usage.ts";
import { mapping } from "../../../protocol/values.ts";
import type { HomeData } from "../../home/home-data.ts";
import { memberIcons, usageIcons } from "./member-icons.ts";
import { page } from "./page.ts";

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
  function show(
    remote: Remote,
    target: Identity,
    leaves: Leaf[],
    device: boolean,
  ) {
    if (current() !== remote) return;
    const type = device ? "spook.deviceDetails" : "spook.entityDetails";
    const key = type + ":" + target.id;
    const existing = panels.get(key);
    if (existing?.remote === remote) {
      existing.update(target, leaves);
      return existing.panel.reveal();
    }
    const title = display(target.name);
    const panel = window.createWebviewPanel(
      type,
      title,
      window.activeTextEditor?.viewColumn ?? 1,
      { enableScripts: true, enableCommandUris: false, localResourceRoots: [] },
    );
    panels.set(key, { remote, panel, update, refresh });
    const valid = () =>
      current() === remote && panels.get(key)?.panel === panel;
    let ids = subscribedIds(leaves);
    let status = "";
    let generation = 0;
    let running = false;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const states = new Map<string, Entity | undefined>();
    const attributes = liveAttributes(target.id);
    let matches: Usage[] = [];
    const updateIcons = memberIcons(tools.data?.(), (icons) => {
      if (visible()) void panel.webview.postMessage({ icons });
    });
    let searchVersion = 0;
    let historyVersion = 0;
    let overview = true;
    let historyUnavailable = false;
    let hours = 3;
    const timeline = liveHistory();
    let clock: ReturnType<typeof setTimeout> | undefined;
    function plot() {
      if (historyUnavailable) {
        historyUnavailable = false;
        return {
          items: [],
          start: 0,
          end: 0,
          message: t(
            "History unavailable. Check that Recorder and History are enabled.",
          ),
        };
      }
      const chart = timeline.plot(
        hours,
        states.get(target.id)?.unit ?? leaves[0]?.entity?.unit,
      );
      // The time axis shows minutes. Advance quiet charts from the local
      // samples without fetching Recorder or repainting attributes.
      if (chart && status === "Live" && chart.items.length && !clock) {
        clock = setTimeout(
          () => {
            clock = undefined;
            if (!visible() || !overview) return;
            timeline.redraw();
            const history = plot();
            if (history) void panel.webview.postMessage({ history });
          },
          60_000 - (Date.now() % 60_000),
        );
      }
      return chart;
    }
    const visible = () => valid() && panel.visible;
    async function history() {
      const version = ++historyVersion;
      historyUnavailable = false;
      timeline.begin(states.get(target.id));
      try {
        const result = await chartStates(remote.client, target.id, hours);
        if (!visible() || version !== historyVersion) return;
        timeline.merge(result);
        render();
      } catch {
        if (!visible() || version !== historyVersion) return;
        historyUnavailable = true;
        if (overview) void panel.webview.postMessage({ history: plot() });
      }
    }
    async function search() {
      const version = ++searchVersion;
      matches = [];
      try {
        const result = await usedIn(remote, target.id, device);
        if (!visible() || version !== searchVersion) return;
        matches = result.items;
        void panel.webview.postMessage({
          usage: matches.map(({ label, kind }) => ({ label, kind: t(kind) })),
          truncated: result.truncated,
          version,
        });
        const data = tools.data?.();
        if (!data || !matches.length) return;
        const currentSearch = () => visible() && version === searchVersion;
        const shapes = await usageIcons(data, matches, currentSearch).catch(
          () => undefined,
        );
        if (shapes && currentSearch())
          void panel.webview.postMessage({ usageIcons: shapes, version });
      } catch {
        if (visible() && version === searchVersion)
          void panel.webview.postMessage({ usage: [], unavailable: true });
      }
    }
    function latest(leaf: Leaf) {
      return states.has(leaf.id)
        ? { ...leaf, entity: states.get(leaf.id) }
        : leaf;
    }
    let watched = false;
    function render() {
      clearTimeout(timer);
      timer = undefined;
      if (!valid() || !panel.visible) return;
      if (device) void updateIcons(leaves.map(latest));
      watched = !device && tools.watched(target.id);
      const values = leaves.map((leaf) =>
        display(targetCard("entity", leaf, latest(leaf).entity).value ?? ""),
      );
      void panel.webview.postMessage({
        status,
        values,
        device: !device && !!leaves[0].device,
        editable: !device && latest(leaves[0]).entity?.editable,
        watched,
        hasState: !device && !!latest(leaves[0]).entity,
        hours,
        ...(overview &&
          !device && {
            attributes: attributes.rows(),
            history: plot(),
            rows: details(latest(leaves[0])),
          }),
      });
    }
    function pause() {
      clearTimeout(clock);
      clock = undefined;
      running = false;
      generation++;
      clearTimeout(timer);
      timer = undefined;
      stop?.();
      stop = undefined;
      updateIcons.reset();
      states.clear();
      attributes.clear();
      matches = [];
      searchVersion++;
      historyVersion++;
      historyUnavailable = false;
      timeline.clear();
    }
    function start() {
      running = true;
      status = ids.length ? "Connecting…" : "";
      render();
      // Core treats an empty filter as a subscription to every entity.
      if (!device) void history();
      if (!ids.length) return;
      const version = generation;
      const active = () => valid() && version === generation && panel.visible;
      const update = entityFeed(ids, states);
      void remote.client
        .subscribe("subscribe_entities", { entity_ids: ids }, (event) => {
          if (!active() || !update(event)) return;
          if (!device) {
            attributes.update(event);
            timeline.capture(states.get(target.id));
          }
          if (status !== "Live") timeline.redraw();
          status = "Live";
          timer ??= setTimeout(render, 100);
        })
        .then(
          (unsubscribe) => {
            if (active()) stop = unsubscribe;
            else unsubscribe();
          },
          () => {
            if (!active()) return;
            status = "Live updates unavailable";
            render();
          },
        );
    }
    async function run(action: unknown) {
      if (!valid() || !panel.visible) return;
      if (action === "overview-tab" || action === "usage-tab") {
        if (overview === (action === "overview-tab")) return;
        overview = action === "overview-tab";
        if (!overview) {
          clearTimeout(clock);
          clock = undefined;
        } else if (running && !device) {
          timeline.redraw();
          render();
        }
        return;
      }
      if (action === "ready" || action === "ready-usage") {
        overview = action === "ready";
        void search();
        updateIcons.reset();
        if (running) {
          timeline.redraw();
          render();
        } else start();
        return;
      }
      if (action === "copy") return copy(target.id);
      if (action === "home")
        return openInHome(remote, device ? "device" : "entity", target.id);
      if (action === "usage") return search();
      if (mapping(action)) {
        if (
          typeof action.index === "number" &&
          action.version === searchVersion &&
          Number.isInteger(action.index)
        ) {
          const item = matches[action.index];
          if (item)
            return evidence(
              remote,
              item.ref,
              {
                kind: device ? "device" : "entity",
                id: target.id,
              },
              true,
            );
        }
        if (device) return;
        if (
          typeof action.hours === "number" &&
          [1, 3, 24].includes(action.hours)
        ) {
          hours = action.hours;
          return history();
        }
        const template = attributes.template(action.attribute);
        if (template) return env.clipboard.writeText(template);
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
      const leaf = latest(leaves[0]);
      if (action === "device" && leaf.device)
        return tools.device(remote, leaf.device);
      if (
        action === "helper" &&
        leaf.source === "helper" &&
        leaf.entity?.editable === true
      )
        return openInHome(remote, "helper", leaf.id);
      if (action === "graph") return tools.graph(remote, leaf.id);
      if (action === "watch") {
        await tools.toggle(remote, leaf.id);
        render();
        return;
      }
      if (action === "reveal") return actions.reveal(leaf.id);
      if (
        action === "definition" &&
        (leaf.source !== "helper" || leaf.entity?.editable === false)
      )
        return actions.definition(remote, leaf.id);
      if (action === "local" && actions.folders())
        return actions.local(remote, leaf.id);
      if (action === "runs") return actions.runs(remote, leaf.id);
      if (action === "template")
        return env.clipboard.writeText(
          "{{ states(" + JSON.stringify(leaf.id) + ") }}",
        );
      if (action === "state" && leaf.entity)
        return env.clipboard.writeText(leaf.entity.state);
    }
    const watch = device
      ? undefined
      : tools.watchChanges(() => {
          if (running && visible() && watched !== tools.watched(target.id))
            render();
        });
    panel.onDidDispose(() => {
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
              t("Could not complete the action on {0}.", remote.name),
            );
        }),
    );
    function refresh(catalog: Catalog) {
      if (!valid()) return;
      if (device) {
        const details = catalog.deviceDetails(target.id);
        if (details) update(details.target, details.leaves);
        else panel.dispose();
      } else {
        const leaf = catalog.entities.get(target.id);
        if (leaf) update(leaf, [leaf]);
        else panel.dispose();
      }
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
      ids = subscribedIds(leaves);
      panel.title = display(target.name);
      loadPage();
    }
    function loadPage() {
      panel.webview.html = page(
        remote.name,
        display(target.name),
        target.id,
        leaves,
        device,
        actions.folders(),
        [target.floorName, target.areaName].filter(Boolean).join(" › "),
      );
    }
    loadPage();
  }
  function entity(remote: Remote, leaf: Leaf) {
    show(remote, leaf, [leaf], false);
  }
  function disconnectExcept(next?: Remote) {
    for (const { panel, remote } of panels.values())
      if (remote !== next) panel.dispose();
  }
  return {
    entity,
    device: (remote: Remote, target: Identity, leaves: Leaf[]) =>
      show(remote, target, leaves, true),
    disconnectExcept,
    hasOpen: () => panels.size > 0,
    refresh(catalog: Catalog) {
      for (const open of panels.values()) open.refresh(catalog);
    },
    dispose: () => disconnectExcept(),
  };
}
