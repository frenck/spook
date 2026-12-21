import { t } from "../../../../i18n.ts";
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

type GraphOptions = {
  remote: Remote;
  id: string;
  kind?: Focus["kind"];
  name?: string;
  data?: HomeData;
  current: () => boolean;
  inspect: (id: string) => Promise<unknown>;
  dashboard: (id: string) => Promise<unknown>;
  source?: (owner: DocumentRef, target: Focus) => Promise<unknown>;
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

  function reset() {
    generation++;
    receive = undefined;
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
    const { remote, id, kind = "entity", data, current } = options;
    if (!current() || !validLinkId(kind, id)) return;
    if (!remote.client.result.capabilities.includes("xray.browse")) {
      void window.showInformationMessage(
        t("Update Spook and reconnect to browse X-ray."),
      );
      return;
    }
    const view = show();
    const history: Location[] = [];
    async function render(focus: Location) {
      const request = ++generation;
      const active = () =>
        generation === request && panel === view && current();
      receive = undefined;
      view.title = "X-ray · " + focus.name;
      view.webview.html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'"><p role="status">${htmlText("Reading relationships…")}</p>`;
      const { groups, notes } = await readXray(remote, focus, data);
      if (!active()) return;

      // Webview messages can only follow rows from the current response.
      const links = new Map<string, Relationship>();
      view.webview.html = graphHtml(
        {
          title: focus.name,
          subtitle: focus.id,
          notes: notes.map((note) => t(note)),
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
        },
        crypto.randomUUID().replaceAll("-", ""),
      );

      receive = async (message) => {
        if (!active() || !mapping(message)) return;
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
              if (focus.kind === "entity") await options.inspect(focus.id);
              return;
            case "source":
            case "open": {
              if (typeof message.key !== "string") return;
              const link = links.get(message.key);
              if (!link) return;
              if (message.action === "source") {
                const match = evidence(focus, link);
                if (match) await options.source?.(match.owner, match.target);
              } else if (link.target.kind === "dashboard") {
                await options.dashboard(link.target.id);
              } else {
                history.push(focus);
                if (history.length > 100) history.shift();
                await render({ ...link.target, name: link.name });
              }
            }
          }
        } catch {
          if (active())
            void window.showWarningMessage(
              t(
                "Could not open this X-ray relationship. Refresh the graph and try again.",
              ),
            );
        }
      };
    }
    await render({ kind, id, name: options.name || id });
  }

  return { open, clear };
}
