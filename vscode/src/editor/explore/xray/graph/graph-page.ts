import { type WebviewPanel, window } from "vscode";

import { hasPanel } from "../../../../connection/panel-link.ts";
import type { Remote } from "../../../../connection/session.ts";
import { momentText, t } from "../../../../i18n.ts";
import { mapping } from "../../../../protocol/values.ts";
import { type DocumentRef, entityReference } from "../../../drafts/draft.ts";
import type { HomeData } from "../../../home/home-data.ts";
import {
  type Focus,
  readXray,
  type Relationship,
  type Side,
  type SideName,
  unreadXray,
} from "../relationships.ts";
import { graphHtml, readingHtml } from "./layout.ts";
import type { GraphModel, GraphSide, GraphView } from "./model.ts";

export type GraphOptions = {
  remote: Remote;
  id: string;
  kind?: Focus["kind"];
  name?: string;
  data: () => HomeData | undefined;
  current: (remote: Remote) => boolean;
  inspect: (remote: Remote, id: string) => Promise<unknown>;
  dashboard: (remote: Remote, id: string) => Promise<unknown>;
  panel: (remote: Remote, focus: Focus) => Promise<unknown>;
  source: (
    remote: Remote,
    owner: DocumentRef,
    target: Focus,
  ) => Promise<unknown>;
};

// Every answer gives its rows other keys. The place of a row stays the same.
type Position = { query: string; scroll: number; place: string };
type Location = Focus & { name: string; position?: Position };
type Answer = { side: Side; at: number };

function placeOf(name: SideName, group: string, { target }: Relationship) {
  return [name, group, target.kind, target.id].join("/");
}

function positionIn(
  { query, scroll }: Record<string, unknown>,
  place: string,
): Position {
  return {
    query: typeof query === "string" ? query.slice(0, 1000) : "",
    scroll: typeof scroll === "number" && scroll > 0 ? scroll : 0,
    place,
  };
}

// The document that a relationship is written in, and what to look for there.
function evidence(focus: Focus, link: Relationship) {
  if (!link.source) return;
  const owner = link.source === "focus" ? focus : link.target;
  const target = link.source === "focus" ? link.target : focus;
  if (target.kind === "dashboard") return;
  if (owner.kind === "dashboard") return { owner, target };
  if (owner.kind === "entity" && /^(automation|script)\./.test(owner.id))
    return { owner: entityReference(owner.id), target };
}

function nonce() {
  return crypto.randomUUID().replaceAll("-", "");
}

// One graph in the panel, with the way back through what was opened from it.
export class GraphPage {
  private readonly view: WebviewPanel;
  private readonly options: GraphOptions;
  // Whether the panel still shows this page, and not a newer one.
  private readonly shown: () => boolean;
  private remote: Remote;
  private focus: Location;
  private readonly history: Location[] = [];
  // The last answer about each side of the focus, and when it was given.
  private answers: Partial<Record<SideName, Answer>> = {};
  private links = new Map<string, { link: Relationship; place: string }>();
  private offline = false;
  private interrupted = false;
  // Another number means that something newer started, or that the home left.
  private generation = 0;

  constructor(view: WebviewPanel, options: GraphOptions, shown: () => boolean) {
    const { remote, id, kind = "entity", name } = options;
    this.view = view;
    this.options = options;
    this.shown = shown;
    this.remote = remote;
    this.focus = { kind, id, name: name || id };
  }

  get home() {
    return this.remote.home;
  }

  read() {
    return this.render(this.focus);
  }

  async receive(message: unknown) {
    if (!mapping(message)) return;
    if (message.action === "ready") {
      this.tellConnection();
      return;
    }
    if (this.offline || !this.options.current(this.remote)) return;

    const request = this.generation;
    try {
      await this.act(message);
    } catch {
      if (this.isCurrent(request))
        void window.showWarningMessage(
          t(
            "Could not open this X-ray relationship. Refresh the graph and try again.",
          ),
        );
    }
  }

  // After a drop the graph stays, with its time. It only reads again by
  // itself when the connection was lost before there was an answer.
  changeConnection(next?: Remote) {
    if (next === this.remote || (!next && this.offline)) return;

    this.generation++;
    this.offline = !next;
    this.interrupted = true;
    if (next) this.remote = next;
    if (Object.keys(this.answers).length) this.tellConnection();
    else if (next) void this.read();
    else this.drawUnread();
  }

  private isCurrent(request: number) {
    return (
      this.generation === request &&
      this.shown() &&
      this.options.current(this.remote)
    );
  }

  private async act(message: Record<string, unknown>) {
    const { focus, remote, options } = this;
    switch (message.action) {
      case "refresh":
        return this.render(focus);
      case "back": {
        const previous = this.history.pop();
        if (previous) await this.render(previous);
        return;
      }
      case "inspect":
        if (focus.kind === "entity") await options.inspect(remote, focus.id);
        return;
      case "panel":
        await options.panel(remote, focus);
        return;
      case "source": {
        const link = this.rowOf(message)?.link;
        const match = link && evidence(focus, link);
        if (match) await options.source(remote, match.owner, match.target);
        return;
      }
      case "open":
        return this.follow(message);
    }
  }

  // Webview messages can only follow rows from the page that is there now.
  private rowOf({ key }: Record<string, unknown>) {
    if (typeof key === "string") return this.links.get(key);
  }

  private async follow(message: Record<string, unknown>) {
    const row = this.rowOf(message);
    if (!row) return;
    const { target, name } = row.link;
    if (target.kind === "dashboard") {
      await this.options.dashboard(this.remote, target.id);
      return;
    }
    const position = positionIn(message, row.place);
    this.history.push({ ...this.focus, position });
    if (this.history.length > 100) this.history.shift();
    await this.render({ ...target, name });
  }

  private async render(next: Location) {
    const request = ++this.generation;
    const { view, remote } = this;
    // Refreshing leaves the page alone until there is something newer.
    if (next !== this.focus || !Object.keys(this.answers).length) {
      this.focus = next;
      this.answers = {};
      this.links = new Map();
      view.title = "X-ray · " + next.name;
      view.webview.html = readingHtml(next.name, nonce(), view.webview);
    }
    const [xray, panelThere] = await Promise.all([
      readXray(remote, next, this.options.data()),
      hasPanel(remote.client),
    ]);
    if (!this.isCurrent(request)) return;

    this.interrupted = false;
    this.links = new Map();
    this.draw({
      title: next.name,
      subtitle: next.id,
      uses: this.sideOf("uses", xray.uses),
      usedBy: this.sideOf("usedBy", xray.usedBy),
      back: this.history.length > 0,
      inspect: next.kind === "entity",
      panel: panelThere,
      view: this.viewAt(next.position),
    });
  }

  private draw(model: GraphModel) {
    const { webview } = this.view;
    webview.html = graphHtml(model, nonce(), webview);
  }

  private drawUnread() {
    const { uses, usedBy } = unreadXray();
    const unread = ({ notes }: Side): GraphSide => ({
      groups: [],
      notes,
      coverage: "failed",
      retry: false,
    });
    this.draw({
      title: this.focus.name,
      subtitle: this.focus.id,
      uses: unread(uses),
      usedBy: unread(usedBy),
      back: false,
      inspect: false,
      panel: false,
    });
  }

  // A hidden page starts over, so it asks for this again.
  private tellConnection() {
    const { offline } = this;
    const notes = [];
    if (offline) notes.push(t("Disconnected."));
    const times = Object.values(this.answers).map(({ at }) => at);
    if (times.length && (offline || this.interrupted))
      notes.push(
        t("This is how it was at {0}.", momentText(Math.max(...times))),
      );
    void this.view.webview.postMessage({
      connection: notes.join(" "),
      offline,
    });
  }

  private groupsOf(name: SideName, { groups }: Side): GraphSide["groups"] {
    return Array.from(groups, ([label, items]) => ({
      label: t(label),
      rows: items.map((link) => {
        const key = crypto.randomUUID();
        if (!link.missing)
          this.links.set(key, { link, place: placeOf(name, label, link) });
        return {
          key,
          ...link.target,
          name: link.name,
          evidence: link.evidence,
          missing: !!link.missing,
          source: !link.missing && !!evidence(this.focus, link),
        };
      }),
    }));
  }

  private sideOf(name: SideName, side: Side): GraphSide {
    const { notes, coverage } = side;
    const failed = coverage === "failed";
    const older = failed && this.answers[name];
    if (!failed) this.answers[name] = { side, at: Date.now() };
    if (!older)
      return {
        groups: this.groupsOf(name, side),
        notes,
        coverage,
        retry: failed,
      };

    // An older answer says more than none, as long as it says its age.
    return {
      groups: this.groupsOf(name, older.side),
      notes: [
        ...notes,
        t("This is how it was at {0}.", momentText(older.at)),
        ...older.side.notes,
      ],
      coverage: older.side.coverage,
      retry: true,
    };
  }

  private viewAt(position?: Position): GraphView | undefined {
    if (!position) return;
    const { query, scroll, place } = position;
    const key = [...this.links].find(([, row]) => row.place === place)?.[0];
    return { query, scroll, key };
  }
}
