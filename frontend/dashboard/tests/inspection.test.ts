import { afterEach, expect, it, vi } from "vitest";
import { inspectPage } from "../src/inspection";
import type { HomeAssistant } from "@spook/shared/hass";

afterEach(() => {
  history.replaceState(null, "", "/");
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
});

async function pair(whileWaiting = () => {}) {
  const config = { type: "button" };
  const root = Object.assign(document.createElement("hui-root"), {
    config: { views: [{ cards: [config] }] },
  });
  const cancel = vi.fn();
  const card = Object.assign(document.createElement("hui-card"), {
    config,
    animate: vi.fn(() => ({ cancel })),
  });
  const control = document.createElement("button");
  card.append(control);
  root.append(card);
  document.body.append(root);
  let deliver!: (event: object) => void;
  const unsubscribe = vi.fn(async () => {});
  const sendMessagePromise = vi.fn(async () => {});
  const connection = {
    subscribeMessage: async (callback: typeof deliver) => {
      deliver = callback;
      whileWaiting();
      return unsubscribe;
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    sendMessagePromise,
  };
  await inspectPage(
    connection as unknown as HomeAssistant["connection"],
    "a".repeat(32),
  );
  const button = document.querySelector<HTMLButtonElement>(
    "button[aria-pressed]",
  )!;
  return {
    card,
    cancel,
    button,
    control,
    deliver,
    sendMessagePromise,
    unsubscribe,
  };
}

it("captures a pick before a card can act, then restores normal clicks", async () => {
  const { button, control, sendMessagePromise } = await pair();
  const click = vi.fn();
  control.addEventListener("click", click);
  button.click();
  control.click();
  expect(click).not.toHaveBeenCalled();
  expect(sendMessagePromise).toHaveBeenCalledWith({
    type: "spook/editor/point",
    side: "browser",
    session: "a".repeat(32),
    path: ["views", 0, "cards", 0],
  });
  control.click();
  expect(click).toHaveBeenCalledTimes(1);
});

it("stays off a page somebody went to while it was connecting", async () => {
  const { button, control, unsubscribe } = await pair(() =>
    history.pushState(null, "", "/energy"),
  );
  const click = vi.fn();
  control.addEventListener("click", click);
  control.click();

  expect(button).toBeNull();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(click).toHaveBeenCalledOnce();
});

it("clears highlights, cancels picking on escape and releases the page on close", async () => {
  const {
    button,
    control,
    deliver,
    card,
    cancel,
    unsubscribe,
    sendMessagePromise,
  } = await pair();
  deliver({ path: ["views", 0, "cards", 0] });
  expect(card.animate).toHaveBeenCalledOnce();
  deliver({ path: [] });
  expect(cancel).toHaveBeenCalledOnce();
  button.click();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  control.click();
  expect(sendMessagePromise).not.toHaveBeenCalled();
  button.click();
  deliver({ closed: true });
  expect(button.isConnected).toBe(false);
  expect(unsubscribe).toHaveBeenCalledOnce();
  control.click();
  expect(sendMessagePromise).not.toHaveBeenCalled();
});

it("scrolls only on explicit reveal and never when picking", async () => {
  const { card, deliver, button } = await pair();
  const scrollIntoView = vi.fn();
  Object.assign(card, { scrollIntoView });
  const path = ["views", 0, "cards", 0];
  deliver({ path });
  expect(scrollIntoView).not.toHaveBeenCalled();
  deliver({ path, reveal: true });
  expect(scrollIntoView).toHaveBeenCalledWith(
    expect.objectContaining({ block: "center" }),
  );
  button.click();
  deliver({ path, reveal: true });
  button.click();
  expect(scrollIntoView).toHaveBeenCalledOnce();
});

it("draws its line around what people see of a card", async () => {
  const { card, control, deliver } = await pair();
  // Home Assistant shows a card this way. A browser draws no line around it.
  card.style.display = "inline";
  control.style.display = "block";
  const lined = vi.fn(() => ({ cancel: vi.fn() }));
  control.animate = lined as never;
  deliver({ path: ["views", 0, "cards", 0] });
  expect(lined).toHaveBeenCalledOnce();
  expect(card.animate).not.toHaveBeenCalled();
});
