import { momentText, t } from "../../../../i18n.ts";
import { tellTooOld } from "../../../open-update.ts";
import { htmlText } from "../../../../webview-text.ts";
import {
  ViewColumn,
  window,
  type ExtensionContext,
  type WebviewPanel,
} from "vscode";
import { validLinkId } from "../../../../connection/entity-link.ts";
import { hasPanel } from "../../../../connection/panel-link.ts";
import type { Remote } from "../../../../connection/session.ts";
import { mapping } from "../../../../protocol/values.ts";
import { entityReference, type DocumentRef } from "../../../drafts/draft.ts";
import type { HomeData } from "../../../home/home-data.ts";
import {
  readXray,
  unreadXray,
  type Focus,
  type Relationship,
  type Side,
  type SideName,
} from "../relationships.ts";
import { graphHtml } from "./layout.ts";
import type { GraphModel, GraphSide, GraphView } from "./model.ts";

type GraphOptions = {
  remote: Remote;
  id: string;
  kind?: Focus["kind"];
  name?: string;
  data: () => HomeData | undefined;
  current: (remote: Remote) => boolean;
  inspect: (remote: Remote, id: string) => Promise<unknown>;
  dashboard: (remote: Remote, id: string) => Promise<unknown>;
  panel: (remote: Remote, focus: Focus) => Promise<unknown>;
  source?: (
    remote: Remote,
    owner: DocumentRef,
    target: Focus,
  ) => Promise<unknown>;
};

// Every answer gives its rows other keys. The place of a row stays the same.
type Left = { query: string; scroll: number; place: string };
type Location = Focus & { name: string; left?: Left };
type Shown = { side: Side; at: number };

function placeOf(name: SideName, group: string, { target }: Relationship) {
  return [name, group, target.kind, target.id].join("/");
}

function leftAt(message: Record<string, unknown>, place: string): Left {
  const { query, scroll } = message;
  return {
    query: typeof query === "string" ? query.slice(0, 1000) : "",
    scroll: typeof scroll === "number" && scroll > 0 ? scroll : 0,
    place,
  };
}

function evidence(focus: Focus, link: Relationship) {
  if (!link.source) return;
  const owner = link.source === "focus" ? focus : link.target;
  const target = link.source === "focus" ? link.target : focus;
  if (target.kind === "dashboard") return;
  if (owner.kind === "dashboard") return { owner, target };
  if (owner.kind === "entity" && /^(automation|script)\./.test(owner.id))
    return { owner: entityReference(owner.id), target };
}

export function registerGraph(context: ExtensionContext) {
  let panel: WebviewPanel | undefined;
  let generation = 0;
  let receive: ((message: unknown) => Promise<void>) | undefined;
  let follow: ((remote?: Remote, away?: string) => void) | undefined;

  function reset() {
    generation++;
    receive = undefined;
    follow = undefined;
    panel = undefined;
  }

  function clear() {
    const previous = panel;
    reset();
    previous?.dispose();
  }
  context.subscriptions.push({ dispose: clear });

  function show() {
    if (panel) {
      panel.reveal(ViewColumn.Beside, true);
      return panel;
    }
    const view = window.createWebviewPanel(
      "spook.xrayGraph",
      "X-ray",
      { viewColumn: ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [], enableCommandUris: false },
    );
    panel = view;
    const messages = view.webview.onDidReceiveMessage((message: unknown) => {
      if (panel === view) return receive?.(message);
    });
    view.onDidDispose(() => {
      messages.dispose();
      if (panel === view) reset();
    });
    return view;
  }

  async function open(options: GraphOptions) {
    const { id, kind = "entity", data, current } = options;
    let { remote } = options;
    if (!current(remote) || !validLinkId(kind, id)) return;
    if (!remote.client.result.capabilities.includes("xray.browse")) {
      void tellTooOld(remote, "xray");
      return;
    }
    const view = show();
    const history: Location[] = [];
    let focus: Location = { kind, id, name: options.name || id };
    // The last answer about each side of the focus, and when it was given.
    let answers: Partial<Record<SideName, Shown>> = {};
    let links = new Map<string, { link: Relationship; place: string }>();
    let offline = false;
    let interrupted = false;

    // A hidden page starts over, so it asks for this again.
    function tellConnection() {
      const notes = [];
      if (offline) notes.push(t("Disconnected."));
      const times = Object.values(answers).map(({ at }) => at);
      if (times.length && (offline || interrupted))
        notes.push(
          t("This is how it was at {0}.", momentText(Math.max(...times))),
        );
      void view.webview.postMessage({ connection: notes.join(" "), offline });
    }

    function draw(model: GraphModel) {
      view.webview.html = graphHtml(
        model,
        crypto.randomUUID().replaceAll("-", ""),
      );
    }

    // Webview messages can only follow rows from the page that is there now.
    function rowsOf(name: SideName, { groups }: Side): GraphSide["groups"] {
      return Array.from(groups, ([label, items]) => ({
        label: t(label),
        rows: items.map((link) => {
          const key = crypto.randomUUID();
          if (!link.missing)
            links.set(key, { link, place: placeOf(name, label, link) });
          return {
            key,
            ...link.target,
            name: link.name,
            evidence: link.evidence,
            missing: !!link.missing,
            source:
              !!options.source && !link.missing && !!evidence(focus, link),
          };
        }),
      }));
    }

    function sideOf(name: SideName, side: Side): GraphSide {
      const failed = side.coverage === "failed";
      const older = failed ? answers[name] : undefined;
      if (!failed) answers[name] = { side, at: Date.now() };
      if (!older)
        return {
          groups: rowsOf(name, side),
          notes: side.notes,
          coverage: side.coverage,
          retry: failed,
        };

      // An older answer says more than none, as long as it says its age.
      return {
        groups: rowsOf(name, older.side),
        notes: [
          ...side.notes,
          t("This is how it was at {0}.", momentText(older.at)),
          ...older.side.notes,
        ],
        coverage: older.side.coverage,
        retry: true,
      };
    }

    function viewOf(left?: Left): GraphView | undefined {
      if (!left) return;
      const { query, scroll, place } = left;
      const key = [...links].find(([, row]) => row.place === place)?.[0];
      return { query, scroll, key };
    }

    async function render(next: Location) {
      const request = ++generation;
      const active = () =>
        generation === request && panel === view && current(remote);
      // Refreshing leaves the page alone until there is something newer.
      if (next !== focus || !Object.keys(answers).length) {
        focus = next;
        answers = {};
        links = new Map();
        view.title = "X-ray · " + focus.name;
        view.webview.html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'"><p role="status">${htmlText("Reading relationships…")}</p>`;
      }
      const [xray, panelThere] = await Promise.all([
        readXray(remote, focus, data()),
        hasPanel(remote.client),
      ]);
      if (!active()) return;

      interrupted = false;
      links = new Map();
      draw({
        title: focus.name,
        subtitle: focus.id,
        uses: sideOf("uses", xray.uses),
        usedBy: sideOf("usedBy", xray.usedBy),
        back: history.length > 0,
        inspect: focus.kind === "entity",
        panel: panelThere,
        view: viewOf(focus.left),
      });
    }

    receive = async (message) => {
      if (panel !== view || !mapping(message)) return;
      if (message.action === "ready") {
        tellConnection();
        return;
      }
      if (offline || !current(remote)) return;
      const request = generation;
      try {
        switch (message.action) {
          case "refresh":
            return await render(focus);
          case "back": {
            const previous = history.pop();
            if (previous) await render(previous);
            return;
          }
          case "inspect":
            if (focus.kind === "entity")
              await options.inspect(remote, focus.id);
            return;
          case "panel":
            await options.panel(remote, focus);
            return;
          case "source":
          case "open": {
            if (typeof message.key !== "string") return;
            const row = links.get(message.key);
            if (!row) return;
            const { link, place } = row;
            if (message.action === "source") {
              const match = evidence(focus, link);
              if (match)
                await options.source?.(remote, match.owner, match.target);
            } else if (link.target.kind === "dashboard") {
              await options.dashboard(remote, link.target.id);
            } else {
              history.push({ ...focus, left: leftAt(message, place) });
              if (history.length > 100) history.shift();
              await render({ ...link.target, name: link.name });
            }
          }
        }
      } catch {
        if (generation === request && panel === view && current(remote))
          void window.showWarningMessage(
            t(
              "Could not open this X-ray relationship. Refresh the graph and try again.",
            ),
          );
      }
    };

    // After a drop the graph stays, with its time. It only reads again by
    // itself when the connection was lost before there was an answer.
    follow = (next, away) => {
      if ((next?.home ?? away) !== remote.home) {
        clear();
        return;
      }
      if (next === remote || (!next && offline)) return;

      generation++;
      offline = !next;
      interrupted = true;
      if (next) remote = next;
      if (Object.keys(answers).length) tellConnection();
      else if (next) void render(focus);
      else {
        const { uses, usedBy } = unreadXray();
        const unread = ({ notes }: Side): GraphSide => ({
          groups: [],
          notes,
          coverage: "failed",
          retry: false,
        });
        draw({
          title: focus.name,
          subtitle: focus.id,
          uses: unread(uses),
          usedBy: unread(usedBy),
          back: false,
          inspect: false,
          panel: false,
        });
      }
    };
    await render(focus);
  }

  return {
    open,
    clear,
    changeHome: (remote?: Remote, away?: string) => follow?.(remote, away),
  };
}
