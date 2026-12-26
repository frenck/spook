import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  defineBadge,
  defineCard,
  defineCardFeature,
  defineDashboardStrategy,
  defineSectionStrategy,
  register,
  registerAll,
  type SpookElementDefinition,
} from "../src/registration";

// A new tag for every test: a custom element stays defined for as long as
// the document lives, and happy-dom keeps one document per file.
let count = 0;
const unique = () => `ghost${++count}`;

class FakeElement extends HTMLElement {}

beforeEach(() => {
  delete window.customCards;
  delete window.customCardFeatures;
  delete window.customBadges;
  delete window.customStrategies;
});

describe("register", () => {
  it("defines a card and puts it in the card picker", () => {
    const tag = `spook-${unique()}-card` as const;

    register(
      defineCard({
        tag,
        element: class extends FakeElement {},
        name: "Ghost",
        description: "A card for testing.",
        documentationURL: "https://spook.boo/test#example",
        preview: true,
      }),
    );

    expect(customElements.get(tag)).toBeDefined();
    expect(window.customCards).toEqual([
      expect.objectContaining({
        type: tag,
        name: "Ghost",
        description: "A card for testing.",
        documentationURL:
          "https://spook.boo/test?utm_source=spook&utm_medium=referral&utm_campaign=spook_integration#example",
        preview: true,
      }),
    ]);
    expect(window.customCardFeatures).toBeUndefined();
    expect(window.customBadges).toBeUndefined();
  });

  it("defines a card feature and puts it in the features editor", () => {
    const tag = `spook-${unique()}-feature` as const;
    const isSupported = () => true;

    register(
      defineCardFeature({
        tag,
        element: class extends FakeElement {},
        name: "Ghost",
        isSupported,
        configurable: true,
      }),
    );

    expect(customElements.get(tag)).toBeDefined();
    expect(window.customCardFeatures).toEqual([
      { type: tag, name: "Ghost", isSupported, configurable: true },
    ]);
  });

  it("defines a badge and puts it in the badge picker", () => {
    const tag = `spook-${unique()}-badge` as const;

    register(
      defineBadge({
        tag,
        element: class extends FakeElement {},
        name: "Ghost",
      }),
    );

    expect(customElements.get(tag)).toBeDefined();
    expect(window.customBadges).toEqual([
      expect.objectContaining({ type: tag, name: "Ghost" }),
    ]);
  });

  it("adds to what other cards already listed", () => {
    const tag = `spook-${unique()}-card` as const;
    window.customCards = [{ type: "mushroom-light-card", name: "Mushroom" }];

    register(
      defineCard({ tag, element: class extends FakeElement {}, name: "Ghost" }),
    );

    expect(window.customCards.map((entry) => entry.type)).toEqual([
      "mushroom-light-card",
      tag,
    ]);
  });

  it("does nothing the second time, when the bundle loads twice", () => {
    const tag = `spook-${unique()}-card` as const;
    const element = class extends FakeElement {};

    register(defineCard({ tag, element, name: "Ghost" }));
    register(
      defineCard({ tag, element: class extends FakeElement {}, name: "Ghost" }),
    );

    expect(customElements.get(tag)).toBe(element);
    expect(window.customCards).toHaveLength(1);
  });
});

describe("register a strategy", () => {
  it("defines a dashboard strategy under the tag Home Assistant looks for", () => {
    const type = "spook";
    const element = class extends FakeElement {};

    register(
      defineDashboardStrategy({
        type,
        element,
        name: "Spook",
        description: "A dashboard for testing.",
        documentationURL: "https://spook.boo/test#example",
      }),
    );

    expect(customElements.get("ll-strategy-dashboard-spook")).toBe(element);
    expect(window.customStrategies).toEqual([
      expect.objectContaining({
        type: "spook",
        strategyType: "dashboard",
        name: "Spook",
        description: "A dashboard for testing.",
        documentationURL:
          "https://spook.boo/test?utm_source=spook&utm_medium=referral&utm_campaign=spook_integration#example",
      }),
    ]);
    expect(window.customCards).toBeUndefined();
  });

  it("defines a section strategy, and lists it for the add section dialog", () => {
    const type = `spook-${unique()}` as const;

    register(
      defineSectionStrategy({
        type,
        element: class extends FakeElement {},
        name: "Ghost",
      }),
    );

    expect(customElements.get(`ll-strategy-section-${type}`)).toBeDefined();
    expect(window.customStrategies).toEqual([
      expect.objectContaining({ type, strategyType: "section", name: "Ghost" }),
    ]);
  });

  it("adds to the list Home Assistant made, and only once", () => {
    const type = `spook-${unique()}` as const;
    const home = { type: "home", strategyType: "dashboard", name: "Home" };
    window.customStrategies = [home] as typeof window.customStrategies;
    const list = window.customStrategies;
    const definition = defineSectionStrategy({
      type,
      element: class extends FakeElement {},
      name: "Ghost",
    });

    register(definition);
    register(definition);

    // The same array: Home Assistant holds on to the one it found.
    expect(window.customStrategies).toBe(list);
    expect(window.customStrategies?.map((entry) => entry.type)).toEqual([
      "home",
      type,
    ]);
  });
});

describe("registerAll", () => {
  it("registers the elements of a directory, the way the entry does", () => {
    registerAll(
      import.meta.glob<SpookElementDefinition>("./elements/*.ts", {
        eager: true,
        import: "default",
      }),
    );

    expect(customElements.get("spook-test-ghost-card")).toBeDefined();
    expect(window.customCards).toEqual([
      expect.objectContaining({ type: "spook-test-ghost-card", name: "Ghost" }),
    ]);
  });

  it("carries on past an element that fails to register", () => {
    const tag = `spook-${unique()}-card` as const;
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    registerAll({
      "./elements/broken.ts": defineCard({
        // Not a valid custom element name, so defining it throws.
        tag: "spook-Broken-card",
        element: class extends FakeElement {},
        name: "Broken",
      }),
      "./elements/fine.ts": defineCard({
        tag,
        element: class extends FakeElement {},
        name: "Fine",
      }),
    });

    expect(customElements.get(tag)).toBeDefined();
    expect(window.customCards?.map((entry) => entry.type)).toEqual([tag]);
    expect(consoleError).toHaveBeenCalledExactlyOnceWith(
      "Spook could not register ./elements/broken.ts",
      expect.anything(),
    );
  });
});

describe("the entry", () => {
  it("loads", async () => {
    await expect(import("../src/spook")).resolves.toBeDefined();
  });
});
