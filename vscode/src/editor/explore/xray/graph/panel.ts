import { momentText, t } from "../../../../i18n.ts";
import { htmlText } from "../../../../webview-text.ts";
import {
  ViewColumn,
  window,
  type ExtensionContext,
  type WebviewPanel,
} from "vscode";
import { validLinkId } from "../../../../connection/entity-link.ts";
import type { Remote } from "../../../../connection/session.ts";
import { mapping } from "../../../../protocol/values.ts";
import { entityReference, type DocumentRef } from "../../../drafts/draft.ts";
import type { HomeData } from "../../../home/home-data.ts";
import { readXray, type Focus, type Relationship } from "../relationships.ts";
import { graphHtml } from "./layout.ts";
import type { GraphModel } from "./model.ts";

type GraphOptions = {
  remote: Remote;
  id: string;
  kind?: Focus["kind"];
  name?: string;
  data: () => HomeData | undefined;
  current: (remote: Remote) => boolean;
  inspect: (remote: Remote, id: string) => Promise<unknown>;
  dashboard: (remote: Remote, id: string) => Promise<unknown>;
  source?: (
    remote: Remote,
    owner: DocumentRef,
    target: Focus,
  ) => Promise<unknown>;
};

type Location = Focus & { name: string };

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
      void window.showInformationMessage(
        t("Update Spook and reconnect to browse X-ray."),
      );
      return;
    }
    const view = show();
    const history: Location[] = [];
    let focus: Location = { kind, id, name: options.name || id };
    // The last answer about the focus, and when it was given.
    let answer: { model: GraphModel; at: number } | undefined;
    let links = new Map<string, Relationship>();
    let offline = false;
    let interrupted = false;

    // A hidden page starts over, so it asks for this again.
    function tellConnection() {
      const notes = [];
      if (offline) notes.push(t("Disconnected."));
      if (answer && (offline || interrupted))
        notes.push(t("This is how it was at {0}.", momentText(answer.at)));
      void view.webview.postMessage({ connection: notes.join(" "), offline });
    }

    function draw(model: GraphModel) {
      view.webview.html = graphHtml(
        model,
        crypto.randomUUID().replaceAll("-", ""),
      );
    }

    async function render(next: Location) {
      const request = ++generation;
      const active = () =>
        generation === request && panel === view && current(remote);
      // Refreshing leaves the page alone until there is something newer.
      if (next !== focus || !answer) {
        focus = next;
        answer = undefined;
        links = new Map();
        view.title = "X-ray · " + focus.name;
        view.webview.html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'"><p role="status">${htmlText("Reading relationships…")}</p>`;
      }
      const { groups, notes, coverage } = await readXray(remote, focus, data());
      if (!active()) return;

      interrupted = false;
      if (coverage === "failed" && answer) {
        // An older answer says more than none, as long as it says its age.
        draw({
          ...answer.model,
          retry: true,
          notes: [
            ...notes,
            t("This is how it was at {0}.", momentText(answer.at)),
          ],
        });
        return;
      }

      // Webview messages can only follow rows from the current response.
      links = new Map();
      const model: GraphModel = {
        title: focus.name,
        subtitle: focus.id,
        notes: notes.map((note) => t(note)),
        coverage,
        retry: coverage === "failed",
        back: history.length > 0,
        inspect: focus.kind === "entity",
        groups: Array.from(groups, ([label, items]) => ({
          label: t(label),
          rows: items.map((link) => {
            const key = crypto.randomUUID();
            if (!link.missing) links.set(key, link);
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
        })),
      };
      draw(model);
      if (coverage !== "failed") answer = { model, at: Date.now() };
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
          case "source":
          case "open": {
            if (typeof message.key !== "string") return;
            const link = links.get(message.key);
            if (!link) return;
            if (message.action === "source") {
              const match = evidence(focus, link);
              if (match)
                await options.source?.(remote, match.owner, match.target);
            } else if (link.target.kind === "dashboard") {
              await options.dashboard(remote, link.target.id);
            } else {
              history.push(focus);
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
      if (answer) tellConnection();
      else if (next) void render(focus);
      else
        draw({
          title: focus.name,
          subtitle: focus.id,
          notes: [],
          coverage: "failed",
          retry: false,
          back: false,
          inspect: false,
          groups: [],
        });
    };
    await render(focus);
  }

  return {
    open,
    clear,
    changeHome: (remote?: Remote, away?: string) => follow?.(remote, away),
  };
}
