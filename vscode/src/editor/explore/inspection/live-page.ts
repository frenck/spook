import {
  type Disposable,
  env,
  type Event,
  type WebviewPanel,
  window,
} from "vscode";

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
import type { Catalog, Leaf } from "../tree/inventory.ts";
import type { Focus } from "../xray/relationships.ts";
import { display } from "./attributes.ts";
import { liveAttributes } from "./live-attributes.ts";
import { memberIcons } from "./member-icons.ts";
import { page } from "./page.ts";
import { pageTimeline } from "./page-timeline.ts";
import type { Usage } from "./usage.ts";
import { usageSearch } from "./usage-search.ts";

type EntityAction = (remote: Remote, id: string) => Promise<unknown>;

// What a page asks of the rest of the editor.
export type PageActions = {
  data: () => HomeData | undefined;
  folders: () => boolean;
  watched: (id: string) => boolean;
  watchChanges: Event<void>;
  copy: (id: string) => Promise<unknown>;
  reveal: (id: string) => Promise<unknown>;
  openInHome: (remote: Remote, kind: Destination, id: string) => Promise<void>;
  evidence: (
    remote: Remote,
    ref: Usage["ref"],
    target: Focus,
    direct: boolean,
  ) => Promise<void>;
  definition: EntityAction;
  local: EntityAction;
  runs: EntityAction;
  toggle: EntityAction;
  graph: EntityAction;
  device: EntityAction;
};

export type Identity = Pick<Leaf, "name" | "id" | "areaName" | "floorName">;
// A page is about one entity, or about a device with its entities.
export type Subject = {
  kind: "entity" | "device";
  target: Identity;
  leaves: Leaf[];
};

// What a page has to know of the list of pages it is in.
type Pages = {
  current: () => Remote | undefined;
  // Another page can have taken its place.
  listed: () => boolean;
  openEntity: (remote: Remote, leaf: Leaf) => void;
  closed: () => void;
};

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

// Whether the page has to be drawn again. States come in on their own.
function sameMembers(before: Leaf[], after: Leaf[]) {
  return (
    before.length === after.length &&
    before.every((leaf, i) => {
      const other = after[i];
      return (
        leaf.id === other.id &&
        leaf.name === other.name &&
        leaf.disabled === other.disabled &&
        leaf.device === other.device &&
        leaf.deviceName === other.deviceName &&
        leaf.source === other.source
      );
    })
  );
}

// The page of one entity or device, live as long as it is on the screen.
export class LivePage {
  readonly panel: WebviewPanel;
  remote: Remote;
  private readonly pages: Pages;
  private readonly actions: PageActions;
  private readonly device: boolean;
  private target: Identity;
  private leaves: Leaf[];

  // The connection dropped. The page keeps what it had and waits.
  private offline = false;
  // Until when the states on the page were known to be right.
  private seen?: number;
  private missing = false;
  // The other tab says where it is used.
  private overview = true;
  private watched = false;

  private status = "";
  private running = false;
  private stop?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private states: LiveEntities = new Map();

  private readonly attributes: ReturnType<typeof liveAttributes>;
  private readonly usage: ReturnType<typeof usageSearch>;
  private readonly timeline: ReturnType<typeof pageTimeline>;
  private updateIcons: ReturnType<typeof memberIcons>;
  private readonly listeners: Disposable[];

  constructor(
    pages: Pages,
    remote: Remote,
    { kind, target, leaves }: Subject,
    actions: PageActions,
  ) {
    this.pages = pages;
    this.remote = remote;
    this.actions = actions;
    this.device = kind === "device";
    this.target = target;
    this.leaves = leaves;

    const visible = () => this.visible();
    const post = (message: object) => this.post(message);
    this.attributes = liveAttributes(target.id);
    this.updateIcons = this.icons();
    this.usage = usageSearch(target.id, this.device, {
      data: actions.data,
      visible,
      post,
    });
    this.timeline = pageTimeline(target.id, {
      visible,
      loaded: () => this.render(),
      moved: () => {
        if (!this.visible() || !this.overview) return;
        const history = this.plot();
        if (history) post({ history });
      },
    });

    this.panel = window.createWebviewPanel(
      this.device ? "spook.deviceDetails" : "spook.entityDetails",
      display(target.name),
      window.activeTextEditor?.viewColumn ?? 1,
      {
        enableScripts: true,
        localResourceRoots: ghostFolder(),
      },
    );
    this.listeners = [onHomeNames(() => this.render())];
    if (!this.device)
      this.listeners.push(
        actions.watchChanges(() => {
          if (
            this.running &&
            this.visible() &&
            this.watched !== actions.watched(this.target.id)
          )
            this.render();
        }),
      );
    this.panel.onDidDispose(() => this.close());
    this.panel.onDidChangeViewState(() => {
      if (!this.panel.visible) this.pause();
      else if (this.valid() && !this.running) this.start();
    });
    this.panel.webview.onDidReceiveMessage(
      (action: unknown) =>
        void this.run(action).catch(() => {
          if (this.valid())
            void window.showErrorMessage(
              t("Could not complete the action on {0}.", homeName(this.remote)),
            );
        }),
    );
    this.load();
  }

  update(target: Identity, leaves: Leaf[]) {
    const same =
      this.target.name === target.name &&
      this.target.floorName === target.floorName &&
      this.target.areaName === target.areaName &&
      sameMembers(this.leaves, leaves);
    this.target = target;
    this.leaves = leaves;
    if (same) return;

    // Retire the old feed before replacing the indexed rows. The new
    // webview sends ready once its DOM can receive the fresh snapshot.
    this.pause();
    this.forget();
    this.panel.title = display(target.name);
    this.load();
  }

  // Not in the list can mean removed, or not loaded yet after a restart.
  // Say it, and leave closing the tab to whoever opened it.
  refresh(catalog: Catalog) {
    // Integrations add their entities one by one while the home starts.
    if (!this.valid() || this.remote.starting) return;
    const { id } = this.target;
    const device = this.device ? catalog.deviceDetails(id) : undefined;
    const leaf = this.device ? undefined : catalog.entities.get(id);
    const missing = !device && !leaf;
    const changed = missing !== this.missing;
    this.missing = missing;
    if (device) this.update(device.target, device.leaves);
    else if (leaf) this.update(leaf, [leaf]);
    if (changed) this.render();
  }

  reconnect(next?: Remote) {
    if (next === this.remote || (!next && this.offline)) return;
    this.pause();
    if (!next) {
      this.offline = true;
      if (this.usage.searching() && this.panel.visible) this.usage.show();
      this.render();
      return;
    }

    this.remote = next;
    this.offline = false;
    this.updateIcons = this.icons();
    if (!this.panel.visible) return;
    this.start();
    if (this.usage.incomplete()) void this.usage.search(next);
  }

  private close() {
    for (const listener of this.listeners) listener.dispose();
    this.pause();
    this.pages.closed();
  }

  private valid() {
    return this.pages.current() === this.remote && this.pages.listed();
  }

  private visible() {
    return this.valid() && this.panel.visible;
  }

  // Also when the home is away, with what the page had.
  private showing() {
    return (
      this.panel.visible && (this.offline ? this.pages.listed() : this.valid())
    );
  }

  private post(message: object) {
    void this.panel.webview.postMessage(message);
  }

  private icons() {
    return memberIcons(this.actions.data(), (icons) => {
      if (this.visible()) this.post({ icons });
    });
  }

  private load() {
    const { target, panel } = this;
    panel.webview.html = page({
      home: homeName(this.remote),
      title: display(target.name),
      id: target.id,
      leaves: this.leaves,
      device: this.device,
      folders: this.actions.folders(),
      location: [target.floorName, target.areaName].filter(Boolean).join(" › "),
      webview: panel.webview,
    });
  }

  private latest(leaf: Leaf) {
    // Without a time of its own, an older state is not shown offline.
    return this.states.has(leaf.id) || this.offline
      ? { ...leaf, entity: this.states.get(leaf.id) }
      : leaf;
  }

  private plot() {
    const entity = this.states.get(this.target.id);
    return this.timeline.plot({
      live: this.status === "Live",
      offline: this.offline,
      seen: this.seen,
      unit: entity?.unit ?? this.leaves[0]?.entity?.unit,
    });
  }

  private statusText() {
    const { offline, seen, status, target } = this;
    if (this.missing && !offline)
      return t(
        "Home Assistant no longer knows {0}.",
        this.device ? display(target.name) : target.id,
      );
    const older =
      status !== "Live" && seen && this.states.size
        ? t("States from {0}", momentText(seen))
        : "";
    if (!offline && !older) return status;
    return [t(offline ? "Disconnected" : status), older]
      .filter(Boolean)
      .join(" · ");
  }

  private render() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.showing()) return;
    const { device, leaves, offline } = this;
    if (device && !offline)
      void this.updateIcons(leaves.map((leaf) => this.latest(leaf)));
    this.watched = !device && this.actions.watched(this.target.id);
    const values = leaves.map((leaf) =>
      display(targetCard("entity", leaf, this.latest(leaf).entity).value ?? ""),
    );
    this.post({
      home: homeName(this.remote),
      status: this.statusText(),
      offline,
      values,
      device: !device && !!leaves[0].device,
      editable: !device && this.latest(leaves[0]).entity?.editable,
      watched: this.watched,
      hasState: !device && !!this.latest(leaves[0]).entity,
      hours: this.timeline.hours(),
      ...(this.overview &&
        !device && {
          attributes: this.attributes.rows(),
          history: this.plot(),
          rows: details(this.latest(leaves[0])),
        }),
    });
  }

  private pause() {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stop?.();
    this.stop = undefined;
    if (this.status === "Live") {
      this.seen = Date.now();
      this.status = "";
    }
    this.updateIcons.reset();
    this.usage.cancel();
    this.timeline.pause();
  }

  private forget() {
    this.states = new Map();
    this.attributes.clear();
    this.timeline.clear();
    this.usage.forget();
    this.seen = undefined;
  }

  private start() {
    const { remote, target, timeline } = this;
    const ids = this.leaves
      .filter((leaf) => !leaf.disabled)
      .map((leaf) => leaf.id);
    this.running = true;
    timeline.clear();
    this.status = ids.length ? "Connecting…" : "";
    this.render();
    if (!this.device) void timeline.load(remote, this.states.get(target.id));
    this.stop = followEntities(
      remote.client,
      ids,
      (live, event) => {
        if (!this.visible()) return;
        // The first event replaces everything from before.
        if (this.states !== live) {
          this.states = live;
          this.attributes.clear();
        }
        if (!this.device) {
          this.attributes.update(event);
          timeline.capture(live.get(target.id));
        }
        if (this.status !== "Live") timeline.redraw();
        this.status = "Live";
        this.timer ??= setTimeout(() => this.render(), 100);
      },
      () => {
        if (!this.visible()) return;
        this.status = "Live updates unavailable";
        this.render();
      },
    );
  }

  private showTab(overview: boolean) {
    if (this.overview === overview) return;
    this.overview = overview;
    if (!overview) this.timeline.stopClock();
    else if ((this.running || this.offline) && !this.device) {
      this.timeline.redraw();
      this.render();
    }
  }

  // The page was loaded, for the first time or again, and starts empty.
  private ready() {
    if (this.offline) {
      this.usage.show();
      this.timeline.redraw();
      this.render();
      return;
    }
    void this.usage.search(this.remote);
    this.updateIcons.reset();
    if (this.running) {
      this.timeline.redraw();
      this.render();
    } else this.start();
  }

  private async run(action: unknown) {
    if (!this.showing()) return;
    if (action === "overview-tab" || action === "usage-tab")
      return this.showTab(action === "overview-tab");
    if (action === "ready" || action === "ready-usage") {
      this.overview = action === "ready";
      return this.ready();
    }

    const { id } = this.target;
    if (action === "copy") return this.actions.copy(id);
    if (action === "template" && !this.device)
      return env.clipboard.writeText(
        "{{ states(" + JSON.stringify(id) + ") }}",
      );
    if (action === "state" && !this.device) {
      const { entity } = this.latest(this.leaves[0]);
      if (entity) await env.clipboard.writeText(entity.state);
      return;
    }
    if (mapping(action) && !this.device) {
      const template = this.attributes.template(action.attribute);
      if (template) return env.clipboard.writeText(template);
    }

    // Everything else asks the home for something.
    if (!this.offline) return this.askHome(action);
  }

  private async askHome(action: unknown) {
    const { remote, target, device, actions } = this;
    const kind = device ? "device" : "entity";
    if (action === "home") return actions.openInHome(remote, kind, target.id);
    if (action === "usage") return this.usage.search(remote);
    if (mapping(action)) {
      const item = this.usage.item(action.index, action.version);
      if (item)
        return actions.evidence(
          remote,
          item.ref,
          { kind, id: target.id },
          true,
        );
      const { hours } = action;
      if (!device && typeof hours === "number" && [1, 3, 24].includes(hours))
        return this.timeline.load(remote, this.states.get(target.id), hours);
      return;
    }
    if (device) {
      if (
        typeof action === "number" &&
        Number.isInteger(action) &&
        this.leaves[action]
      )
        this.pages.openEntity(remote, this.latest(this.leaves[action]));
      return;
    }
    if (action === "watch") {
      await actions.toggle(remote, target.id);
      this.render();
      return;
    }
    return this.entityAction(action);
  }

  // What the buttons on the page of one entity open.
  private async entityAction(action: unknown) {
    const { remote, actions } = this;
    const leaf = this.latest(this.leaves[0]);
    switch (action) {
      case "device":
        return leaf.device && actions.device(remote, leaf.device);
      case "helper":
        if (leaf.source === "helper" && leaf.entity?.editable === true)
          return actions.openInHome(remote, "helper", leaf.id);
        return;
      case "definition":
        if (leaf.source !== "helper" || leaf.entity?.editable === false)
          return actions.definition(remote, leaf.id);
        return;
      case "local":
        return actions.folders() && actions.local(remote, leaf.id);
      case "graph":
        return actions.graph(remote, leaf.id);
      case "reveal":
        return actions.reveal(leaf.id);
      case "runs":
        return actions.runs(remote, leaf.id);
    }
  }
}
