import { passiveCard } from "@spook/shared/passive-card";
import type { HomeAssistant } from "@spook/shared/hass";

type Card = HTMLElement & { hass?: HomeAssistant; preview?: boolean };
type Config = Record<string, unknown>;
type Update = { card: Config | null } | { closed: true } | { not_loaded: true };
type App = HTMLElement & {
  hass?: HomeAssistant;
  provideHass?: (target: { hass?: HomeAssistant }) => void;
};

function panel() {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", "Draft card preview");
  const host = document.createElement("div");
  dialog.append(host);
  const shell = host.attachShadow({ mode: "open" });
  dialog.style.cssText =
    "border:0;background:transparent;padding:0;max-width:96vw;border-radius:20px";
  const style = document.createElement("style");
  style.textContent =
    "dialog[data-spook-preview]::backdrop {background:#15192288;backdrop-filter:blur(4px)}";
  dialog.dataset.spookPreview = "";
  dialog.append(style);
  shell.innerHTML = `
    <style>
      :host { display:block; width:min(440px, 94vw); box-sizing:border-box; padding:0;
        border:1px solid var(--divider-color); border-radius:20px;
        background:var(--primary-background-color); color:var(--primary-text-color);
        box-shadow:0 12px 48px #0003; font:14px/1.5 var(--primary-font-family,sans-serif); }
      header { display:flex; align-items:center; gap:10px; padding:16px 18px; }
      strong { font-weight:600; font-size:16px; }
      span { font-size:12px; color:var(--secondary-text-color); }
      button { margin-left:auto; background:none; color:inherit; border:0;
        font-size:22px; cursor:pointer; padding:2px 6px; border-radius:8px; }
      button:hover { background:var(--secondary-background-color); }
      main { margin:0 16px 16px; pointer-events:none; }
      p { padding:24px; text-align:center; color:var(--secondary-text-color); }
    </style>
    <header><strong>Draft preview</strong><span>Read-only</span>
      <button aria-label="Close preview" title="Close preview">×</button></header>
    <main inert></main>`;
  const content = shell.querySelector("main")!;
  function message(text: string) {
    const p = document.createElement("p");
    p.textContent = text;
    content.replaceChildren(p);
  }
  shell.querySelector("button")!.onclick = () => dialog.close();
  message("Waiting for a card from VS Code…");
  return { dialog, content, message };
}

export async function previewPage(
  connection: HomeAssistant["connection"],
  session: string,
) {
  const { dialog, content, message } = panel();
  const controller = new AbortController();
  const { signal } = controller;
  const route = location.pathname;
  let revision = 0;
  let current: Card | undefined;

  function stop() {
    if (signal.aborted) return;
    controller.abort();
    current = undefined;
    content.replaceChildren();
    dialog.close();
    dialog.remove();
  }
  const app = document.querySelector<App>("home-assistant");
  async function render(config: Config | null) {
    const version = ++revision;
    current = undefined;
    if (!config || !passiveCard(config)) {
      message(
        "Move the cursor inside a supported built-in card with valid YAML.",
      );
      return;
    }
    try {
      if (!window.loadCardHelpers) await customElements.whenDefined("hui-root");
      const helpers = (await window.loadCardHelpers?.()) as
        { createCardElement?: (config: Config) => Card } | undefined;
      if (signal.aborted || revision !== version) return;
      const card = helpers?.createCardElement?.(config);
      if (!card || !app?.hass) throw new Error();
      card.preview = true;
      card.hass = app.hass;
      current = card;
      content.replaceChildren(card);
    } catch {
      if (!signal.aborted && revision === version)
        message("Home Assistant could not render this card.");
    }
  }

  const unsubscribe = await connection.subscribeMessage<Update>(
    (event) => {
      if ("card" in event) void render(event.card);
      else stop();
    },
    { type: "spook/editor/inspect", side: "browser", session, preview: true },
    { resubscribe: false },
  );
  if (signal.aborted) {
    await unsubscribe();
    return;
  }
  signal.addEventListener("abort", () => void unsubscribe().catch(() => {}));
  // Home Assistant retains its recipients for the page lifetime. Forward
  // state through one recipient that releases each discarded card.
  app?.provideHass?.({
    set hass(value: HomeAssistant | undefined) {
      if (current) current.hass = value;
    },
  });
  connection.addEventListener("disconnected", stop);
  signal.addEventListener("abort", () =>
    connection.removeEventListener("disconnected", stop),
  );
  window.addEventListener("pagehide", stop, { signal });
  const navigated = () => {
    if (location.pathname !== route) stop();
  };
  window.addEventListener("location-changed", navigated, { signal });
  window.addEventListener("popstate", navigated, { signal });
  dialog.addEventListener("close", stop, { signal });
  document.body.append(dialog);
  dialog.showModal();
}
