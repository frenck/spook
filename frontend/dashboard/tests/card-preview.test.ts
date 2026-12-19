import { afterEach, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import { previewPage } from "../src/card-preview";

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  delete window.loadCardHelpers;
  vi.restoreAllMocks();
});

async function pair() {
  let deliver!: (event: object) => void;
  let target!: { hass: unknown };
  const unsubscribe = vi.fn(async () => {});
  const conn = {
    subscribeMessage: async (callback: typeof deliver) => {
      deliver = callback;
      return unsubscribe;
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const app = Object.assign(document.createElement("home-assistant"), {
    hass: {},
    provideHass(receiver: typeof target) {
      target = receiver;
    },
  });
  document.body.append(app);
  const factory = vi.fn(() => document.createElement("hui-entity-card"));
  window.loadCardHelpers = async () =>
    ({ createCardElement: factory }) as unknown as Awaited<
      ReturnType<NonNullable<Window["loadCardHelpers"]>>
    >;
  await previewPage(
    conn as unknown as HomeAssistant["connection"],
    "a".repeat(32),
  );
  const dialog = document.querySelector<HTMLDialogElement>(
    "dialog[data-spook-preview]",
  )!;
  const content = dialog
    .querySelector("div")!
    .shadowRoot!.querySelector("main")!;
  return { deliver, target, dialog, content, unsubscribe, factory };
}

it("renders an inert card, forwards state and clears stale content", async () => {
  const { deliver, target, dialog, content, unsubscribe, factory } =
    await pair();
  deliver({
    card: {
      type: "entity",
      entity: "sensor.power",
      tap_action: { action: "toggle" },
    },
  });
  await Promise.resolve();
  expect(content.hasAttribute("inert")).toBe(true);
  expect(factory).toHaveBeenCalledWith({
    type: "entity",
    entity: "sensor.power",
  });
  const card = content.firstElementChild as HTMLElement & { hass: unknown };
  target.hass = { revision: 2 };
  expect(card.hass).toEqual({ revision: 2 });
  deliver({ card: null });
  expect(card.isConnected).toBe(false);
  target.hass = { revision: 3 };
  expect(card.hass).toEqual({ revision: 2 });
  deliver({ closed: true });
  expect(dialog.isConnected).toBe(false);
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("an unsupported nested card clears even a pending render", async () => {
  const { deliver, content, factory } = await pair();
  deliver({ card: { type: "button" } });
  deliver({ card: { type: "grid", cards: [{ type: "custom:untrusted" }] } });
  await Promise.resolve();
  expect(factory).not.toHaveBeenCalled();
  expect(content.textContent).toContain("supported");
});
