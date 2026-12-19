import type { HomeAssistant } from "@spook/shared/hass";
import { inspectionElements } from "./inspection-elements";

type Path = (string | number)[];
type Update =
  { path: Path; reveal?: boolean } | { closed: true } | { not_loaded: true };
type Connection = HomeAssistant["connection"] & {
  sendMessagePromise(message: Record<string, unknown>): Promise<unknown>;
};

function outline(element: Element) {
  // A constant animation leaves the card's own styles untouched on cancel.
  const frame = {
    outline: "3px solid var(--primary-color, #03a9f4)",
    outlineOffset: "-3px",
  };
  return element.animate([frame, frame], { duration: 1, fill: "forwards" });
}

function picker() {
  const button = document.createElement("button");
  button.type = "button";
  button.title = "Select an item to reveal its YAML in VS Code (Esc to cancel)";
  button.setAttribute("aria-label", button.title);
  button.textContent = "⌖  Inspect";
  button.style.cssText = `
    position:fixed; bottom:20px; right:20px; z-index:10000;
    padding:10px 16px; border-radius:24px; border:1px solid var(--divider-color);
    font:500 14px sans-serif; cursor:crosshair;
    box-shadow:0 2px 6px #0003;`;
  return button;
}

export async function inspectPage(
  page: HomeAssistant["connection"],
  session: string,
) {
  const connection = page as Connection;
  const fields = { session, side: "browser" };
  const route = location.pathname;
  const kind = route.includes("/config/automation/edit/")
    ? "automation"
    : route.includes("/config/script/edit/")
      ? "script"
      : "dashboard";
  const button = picker();
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let picking = false;
  let candidates = new Map<Element, Path>();
  let highlight: Animation | undefined;
  let selected: Path = [];
  let retry: ReturnType<typeof setTimeout> | undefined;

  function clear() {
    clearTimeout(retry);
    highlight?.cancel();
    highlight = undefined;
  }

  function stop() {
    if (controller.signal.aborted) return;
    controller.abort();
    clear();
    button.remove();
  }

  function follow(reveal = false, attempt = 0) {
    clear();
    if (picking || !selected.length || controller.signal.aborted) return;
    if (location.pathname !== route) {
      stop();
      return;
    }
    const targets = inspectionElements(document, kind);
    for (const [element, path] of targets) {
      if (
        path.length === selected.length &&
        path.every((part, i) => part === selected[i])
      ) {
        if (reveal)
          element.scrollIntoView({
            block: "center",
            inline: "nearest",
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
              .matches
              ? "instant"
              : "smooth",
          });
        highlight = outline(element);
        return;
      }
    }
    // The first selection can arrive before Home Assistant renders its rows.
    if (attempt < 12)
      retry = setTimeout(() => follow(reveal, attempt + 1), 250);
  }

  function toggle(active: boolean) {
    picking = active;
    candidates = active ? inspectionElements(document, kind) : new Map();
    button.setAttribute("aria-pressed", String(active));
    button.style.background = active
      ? "var(--primary-color)"
      : "var(--card-background-color)";
    button.style.color = active
      ? "var(--text-primary-color)"
      : "var(--primary-text-color)";
    button.textContent = active ? "×  Cancel" : "⌖  Inspect";
    follow();
  }

  function target(event: Event) {
    // Resolve again before committing a click in case the layout changed.
    const targets =
      event.type === "click" ? inspectionElements(document, kind) : candidates;
    for (const node of event.composedPath()) {
      if (!(node instanceof Element)) continue;
      const path = targets.get(node);
      if (path) return { node, path };
    }
  }

  const unsubscribe = await connection.subscribeMessage<Update>(
    (event) => {
      if (!("path" in event)) {
        stop();
        return;
      }
      selected = event.path;
      if (!picking) follow(event.reveal);
    },
    { type: "spook/editor/inspect", ...fields },
    { resubscribe: false },
  );
  if (controller.signal.aborted) {
    await unsubscribe();
    return;
  }
  controller.signal.addEventListener(
    "abort",
    () => void unsubscribe().catch(() => {}),
  );
  document.body.append(button);
  toggle(false);
  button.onclick = () => toggle(!picking);
  window.addEventListener("pagehide", stop, options);
  connection.addEventListener("disconnected", stop);
  controller.signal.addEventListener("abort", () =>
    connection.removeEventListener("disconnected", stop),
  );
  function navigated() {
    if (location.pathname !== route) stop();
  }
  window.addEventListener("location-changed", navigated, options);
  window.addEventListener("popstate", navigated, options);
  window.addEventListener(
    "keydown",
    (event) => {
      if (picking && event.key === "Escape") {
        event.stopImmediatePropagation();
        toggle(false);
      }
    },
    options,
  );
  window.addEventListener(
    "pointerover",
    (event) => {
      if (!picking) return;
      clear();
      const item = target(event);
      if (item) highlight = outline(item.node);
    },
    options,
  );
  // Capture before Home Assistant's gesture handlers can start a hold or tap.
  for (const name of [
    "pointerdown",
    "pointerup",
    "mousedown",
    "mouseup",
    "touchstart",
    "touchend",
    "click",
    "contextmenu",
  ]) {
    window.addEventListener(
      name,
      (event) => {
        if (!picking || event.composedPath().includes(button)) return;
        event.stopImmediatePropagation();
        if (
          name === "pointerdown" ||
          name === "mousedown" ||
          name === "contextmenu"
        )
          event.preventDefault();
        if (name !== "click") return;
        event.preventDefault();
        const item = target(event);
        if (!item) return;
        toggle(false);
        void connection
          .sendMessagePromise({
            type: "spook/editor/point",
            ...fields,
            path: item.path,
          })
          .catch(stop);
      },
      options,
    );
  }
}
