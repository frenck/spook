import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/badges-card";
import {
  forgetHelpers,
  type BadgeConfig,
  type CardHelpers,
  type ConditionEvaluation,
} from "../src/elements/badges/helpers";
import { register } from "../src/registration";
import { settle } from "./repairs-hass";

const TAG = "spook-badges-card";

type CardElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  getGridOptions(): Record<string, unknown>;
  requestUpdate(): void;
  updateComplete: Promise<boolean>;
};

/**
 * What the frontend makes for a badge. In a test it is a plain element
 * that writes down what it was handed, and hides itself on request, like
 * Spook's badges at zero.
 */
class FakeBadge extends HTMLElement {
  public config?: BadgeConfig;

  public hassUpdates = 0;

  public preview?: boolean;

  public connectedWhileHidden?: boolean;

  private _hass?: HomeAssistant;

  public get hass(): HomeAssistant | undefined {
    return this._hass;
  }

  public set hass(hass: HomeAssistant | undefined) {
    this._hass = hass;
    this.hassUpdates++;
  }

  public hideItself(hidden: boolean): void {
    this.hidden = hidden;
    this.dispatchEvent(
      new CustomEvent("badge-visibility-changed", {
        bubbles: true,
        composed: true,
        detail: { value: !hidden },
      }),
    );
  }
}

interface Subscription {
  conditions: unknown[];
  context: { entity_id?: string };
  report: (result: ConditionEvaluation) => void;
  update: Mock<(hass: HomeAssistant) => void>;
  unsubscribe: Mock<() => void>;
}

let made: FakeBadge[];
let subscriptions: Subscription[];

const createBadgeElement = (config: BadgeConfig) => {
  const element = document.createElement("test-badge") as FakeBadge;
  element.config = config;
  made.push(element);
  return element;
};

const subscribeVisibility: NonNullable<CardHelpers["subscribeVisibility"]> = (
  _hass,
  conditions,
  onChange,
  context = {},
) => {
  const subscription: Subscription = {
    conditions,
    context,
    report: onChange,
    update: vi.fn(),
    unsubscribe: vi.fn(),
  };
  subscriptions.push(subscription);
  return subscription;
};

const helpers = (withVisibility = true): CardHelpers => ({
  createBadgeElement,
  ...(withVisibility ? { subscribeVisibility } : {}),
});

const elementClass = () =>
  customElements.get(TAG) as unknown as {
    getStubConfig(
      hass: HomeAssistant,
      entities?: string[],
    ): Record<string, unknown>;
    getConfigForm(): Promise<{
      schema: { name: string; selector: Record<string, unknown> }[];
    }>;
  };

/** Puts the card on a page, the way a section does. */
const show = async (
  config: Record<string, unknown>,
  { preview = false, hass = fakeHass() } = {},
): Promise<CardElement> => {
  const element = document.createElement(TAG) as CardElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.preview = preview;
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

/** The badges on the page, shown or not, in order. */
const onPage = (element: CardElement) => [
  ...element.shadowRoot!.querySelectorAll<FakeBadge>("test-badge"),
];

/** The badges that show. */
const showing = (element: CardElement) =>
  [...element.shadowRoot!.querySelectorAll<HTMLElement>(".badge")]
    .filter((wrapper) => !wrapper.hidden)
    .map((wrapper) => wrapper.querySelector<FakeBadge>("test-badge")!);

const TWO_BADGES = {
  badges: [
    { type: "entity", entity: "light.ceiling" },
    { type: "custom:spook-count-badge", entity: "sensor.lights_on" },
  ],
};

beforeAll(() => {
  customElements.define("test-badge", FakeBadge);
  register(definition);
});

beforeEach(() => {
  made = [];
  subscriptions = [];
  forgetHelpers();
  window.loadCardHelpers = vi.fn(async () => helpers());
});

afterEach(() => {
  document.body.replaceChildren();
  delete window.loadCardHelpers;
});

describe("in the card picker", () => {
  it("is listed with the tag the naming rule asks for, with a preview", () => {
    expect(window.customCards).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("starts with entity badges of the entities it was handed", () => {
    expect(
      elementClass().getStubConfig(fakeHass(), [
        "light.ceiling",
        "sensor.temperature",
        "lock.front_door",
        "sun.sun",
      ]),
    ).toEqual({
      badges: [
        { type: "entity", entity: "light.ceiling" },
        { type: "entity", entity: "sensor.temperature" },
        { type: "entity", entity: "lock.front_door" },
      ],
    });
  });

  it("takes the badges as YAML, and the alignment from a list", async () => {
    const form = await elementClass().getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual([
      "badges",
      "alignment",
    ]);
    expect(form.schema[0].selector).toEqual({ object: {} });
    expect(form.schema[1].selector).toMatchObject({
      select: {
        options: [
          expect.objectContaining({ value: "start" }),
          expect.objectContaining({ value: "center" }),
          expect.objectContaining({ value: "end" }),
        ],
      },
    });
  });
});

describe("its config", () => {
  const card = () => document.createElement(TAG) as CardElement;

  it("needs a list of badges", () => {
    expect(() => card().setConfig({ type: TAG })).toThrow(/badges/);
    expect(() => card().setConfig({ type: TAG, badges: "light.x" })).toThrow(
      /badges/,
    );
  });

  it("refuses a badge that is not one", () => {
    expect(() => card().setConfig({ type: TAG, badges: [42] })).toThrow(
      /badge/,
    );
    expect(() => card().setConfig({ type: TAG, badges: [["x"]] })).toThrow(
      /badge/,
    );
  });

  it("knows three alignments", () => {
    expect(() =>
      card().setConfig({ type: TAG, badges: [], alignment: "middle" }),
    ).toThrow(/alignment/);
    expect(() =>
      card().setConfig({ type: TAG, badges: [], alignment: "end" }),
    ).not.toThrow();
  });

  it("takes the whole width of a section, as high as the badges", () => {
    expect(card().getGridOptions()).toEqual({
      columns: 12,
      rows: "auto",
      min_columns: 3,
    });
  });
});

describe("its badges", () => {
  it("has the frontend make each badge, in order", async () => {
    const element = await show(TWO_BADGES);

    expect(onPage(element).map((badge) => badge.config)).toEqual(
      TWO_BADGES.badges,
    );
  });

  it("makes an entity ID on its own the entity badge, like a view does", async () => {
    const element = await show({ badges: ["sensor.temperature"] });

    expect(onPage(element)[0].config).toEqual({
      type: "entity",
      entity: "sensor.temperature",
      show_name: true,
    });
  });

  it("hands every badge hass and whether it is a preview", async () => {
    const hass = fakeHass();
    const element = await show(TWO_BADGES, { hass, preview: true });

    for (const badge of onPage(element)) {
      expect(badge.hass).toBe(hass);
      expect(badge.preview).toBe(true);
    }
  });

  it("hands a new hass to the same badges, without making them again", async () => {
    const element = await show(TWO_BADGES);
    const before = onPage(element);

    const newer = fakeHass();
    element.hass = newer;
    await settle(element);

    expect(onPage(element)).toEqual(before);
    expect(made).toHaveLength(2);
    expect(before.every((badge) => badge.hass === newer)).toBe(true);
  });

  it("keeps its badges when only the alignment changes", async () => {
    const element = await show(TWO_BADGES);

    element.setConfig({ type: TAG, ...TWO_BADGES, alignment: "center" });
    await settle(element);

    expect(made).toHaveLength(2);
    expect(element.shadowRoot!.querySelector(".badges")!.classList).toContain(
      "center",
    );
  });

  it("makes them again when the badges change", async () => {
    const element = await show(TWO_BADGES);

    element.setConfig({ type: TAG, badges: ["sun.sun"] });
    await settle(element);

    expect(made).toHaveLength(3);
    expect(onPage(element).map((badge) => badge.config)).toEqual([
      { type: "entity", entity: "sun.sun", show_name: true },
    ]);
  });

  it("makes a badge again when the frontend asks, for a type defined late", async () => {
    const element = await show(TWO_BADGES);
    const late = onPage(element)[1];

    late.dispatchEvent(new CustomEvent("ll-rebuild"));
    await settle(element);

    expect(made).toHaveLength(3);
    expect(onPage(element)[1]).not.toBe(late);
    expect(onPage(element)[1].config).toEqual(TWO_BADGES.badges[1]);
  });

  it("turns a badge that throws on hass into an error badge, and feeds the rest", async () => {
    const element = await show(TWO_BADGES);
    const [light, count] = onPage(element);
    Object.defineProperty(light, "hass", {
      set() {
        throw new Error("broken badge");
      },
    });

    const newer = fakeHass();
    element.hass = newer;
    await settle(element);

    expect(onPage(element)[0].config).toEqual({
      type: "error",
      error: "broken badge",
      origConfig: TWO_BADGES.badges[0],
    });
    expect(count.hass).toBe(newer);
  });

  it("tells .inf and -.inf apart, so changing one makes the badges again", async () => {
    const above = (value: number) => ({
      badges: [
        {
          type: "entity",
          entity: "sensor.temperature",
          visibility: [
            { condition: "numeric_state", entity: "x.y", above: value },
          ],
        },
      ],
    });
    const element = await show(above(Infinity));

    element.setConfig({ type: TAG, ...above(-Infinity) });
    await settle(element);

    expect(made).toHaveLength(2);
  });

  it("tells .inf apart from the text Infinity", async () => {
    const element = await show({
      badges: [{ type: "custom:x-badge", limit: Infinity }],
    });

    element.setConfig({
      type: TAG,
      badges: [{ type: "custom:x-badge", limit: "Infinity" }],
    });
    await settle(element);

    expect(made).toHaveLength(2);
  });

  it("tells .inf apart from whatever could stand in for it", async () => {
    const element = await show({
      badges: [{ type: "custom:x-badge", limit: Infinity }],
    });

    element.setConfig({
      type: TAG,
      badges: [{ type: "custom:x-badge", limit: { nonFinite: "Infinity" } }],
    });
    await settle(element);

    expect(made).toHaveLength(2);
  });

  it("makes the badges again when a date in them changes", async () => {
    const element = await show({
      badges: [{ type: "custom:x-badge", at: new Date("2026-12-09") }],
    });

    element.setConfig({
      type: TAG,
      badges: [{ type: "custom:x-badge", at: new Date("2026-12-10") }],
    });
    await settle(element);
    expect(made).toHaveLength(2);

    element.setConfig({
      type: TAG,
      badges: [{ type: "custom:x-badge", at: new Date("2026-12-10") }],
    });
    await settle(element);
    expect(made).toHaveLength(2);
  });

  it("keeps its badges when the same config comes again with keys in another order", async () => {
    const element = await show({
      badges: [{ type: "entity", entity: "light.ceiling" }],
    });

    element.setConfig({
      type: TAG,
      badges: [{ entity: "light.ceiling", type: "entity" }],
    });
    await settle(element);

    expect(made).toHaveLength(1);
  });

  it("puts an error badge in the place of one the frontend cannot make", async () => {
    window.loadCardHelpers = vi.fn(async () => ({
      ...helpers(),
      createBadgeElement: (config: BadgeConfig) => {
        if (config.type === "custom:throws-null-badge") {
          throw null;
        }
        return createBadgeElement(config);
      },
    }));

    const element = await show({
      badges: ["sensor.temperature", { type: "custom:throws-null-badge" }],
    });

    expect(onPage(element).map((badge) => badge.config?.type)).toEqual([
      "entity",
      "error",
    ]);
    expect(onPage(element)[1].config).toMatchObject({
      error: "null",
      origConfig: { type: "custom:throws-null-badge" },
    });
  });

  it("stops listening to the badges it dropped", async () => {
    const element = await show(TWO_BADGES);
    const late = onPage(element)[1];

    element.setConfig({ type: TAG, badges: ["sun.sun"] });
    await settle(element);
    late.dispatchEvent(new CustomEvent("ll-rebuild"));
    await settle(element);

    expect(made).toHaveLength(3);
  });

  it("asks the frontend for its helpers once for every card on the page", async () => {
    await show(TWO_BADGES);
    await show(TWO_BADGES);

    expect(window.loadCardHelpers).toHaveBeenCalledTimes(1);
  });
});

describe("hiding", () => {
  it("leaves out a badge that hid itself, and keeps it on the page", async () => {
    const element = await show(TWO_BADGES);
    const [light, count] = onPage(element);

    count.hideItself(true);
    await settle(element);

    expect(showing(element)).toEqual([light]);
    expect(onPage(element)).toContain(count);
  });

  it("goes when every badge hid itself, and comes back with one", async () => {
    const element = await show(TWO_BADGES);
    const changes: boolean[] = [];
    element.addEventListener("card-visibility-changed", (event) =>
      changes.push((event as CustomEvent).detail.value),
    );

    for (const badge of onPage(element)) {
      badge.hideItself(true);
    }
    await settle(element);

    expect(element.hidden).toBe(true);

    onPage(element)[0].hideItself(false);
    await settle(element);

    expect(element.hidden).toBe(false);
    expect(changes).toEqual([false, true]);
  });

  it("leaves out a badge that hid itself through its style, like the entity filter badge", async () => {
    const element = await show({ badges: ["sensor.temperature"] });
    const [badge] = onPage(element);

    badge.style.display = "none";
    await settle(element);

    expect(showing(element)).toEqual([]);
    expect(element.hidden).toBe(true);
    expect(onPage(element)).toContain(badge);

    badge.style.display = "";
    await settle(element);

    expect(showing(element)).toEqual([badge]);
    expect(element.hidden).toBe(false);
  });

  it("keeps the event of a badge to itself", async () => {
    const element = await show(TWO_BADGES);
    const outside = vi.fn();
    document.body.addEventListener("badge-visibility-changed", outside);

    onPage(element)[0].hideItself(true);
    await settle(element);

    document.body.removeEventListener("badge-visibility-changed", outside);
    expect(outside).not.toHaveBeenCalled();
  });

  it("stays while edited with nothing to show, and says so", async () => {
    const element = await show({ badges: [] }, { preview: true });

    expect(element.hidden).toBe(false);
    expect(element.shadowRoot!.querySelector(".empty")).not.toBeNull();
  });

  it("keeps the badges out of reach while edited, but not what it says", async () => {
    const element = await show(TWO_BADGES, { preview: true });
    const wrappers = [
      ...element.shadowRoot!.querySelectorAll<HTMLElement>(".badge"),
    ];

    expect(wrappers.every((wrapper) => wrapper.inert)).toBe(true);

    for (const badge of onPage(element)) {
      badge.hideItself(true);
    }
    await settle(element);

    expect(
      element.shadowRoot!.querySelector(".empty")?.closest("[inert]"),
    ).toBeNull();
  });

  it("is gone with no badges at all", async () => {
    const element = await show({ badges: [] });

    expect(element.hidden).toBe(true);
  });

  it("never shows a disabled badge, but does while edited", async () => {
    const badges = [
      { type: "entity", entity: "light.ceiling", disabled: true },
    ];

    expect(showing(await show({ badges }))).toEqual([]);
    expect(showing(await show({ badges }, { preview: true }))).toHaveLength(1);
  });
});

describe("visibility conditions", () => {
  const conditional = {
    badges: [
      "light.ceiling",
      {
        type: "entity",
        entity: "sensor.temperature",
        visibility: [{ condition: "state", state: "on" }],
      },
    ],
  };

  it("takes one condition written on its own, like the view does", async () => {
    await show({
      badges: [
        {
          type: "entity",
          entity: "light.ceiling",
          visibility: { condition: "state", state: "on" },
        },
      ],
    });

    expect(subscriptions[0].conditions).toEqual([
      { condition: "state", state: "on" },
    ]);
  });

  it("has the frontend read them, with the badge's entity", async () => {
    await show(conditional);

    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0].conditions).toEqual([
      { condition: "state", state: "on" },
    ]);
    expect(subscriptions[0].context).toEqual({
      entity_id: "sensor.temperature",
    });
  });

  it("leaves the badge out until they are known to hold", async () => {
    const element = await show(conditional);
    const [light, temperature] = made;

    expect(showing(element)).toEqual([light]);

    subscriptions[0].report("visible");
    await settle(element);
    expect(showing(element)).toEqual([light, temperature]);

    subscriptions[0].report("hidden");
    await settle(element);
    expect(showing(element)).toEqual([light]);
  });

  it("takes a badge left out off the page, like the view does", async () => {
    const element = await show(conditional);

    expect(onPage(element)).toHaveLength(1);
  });

  it("keeps a badge that asks to stay connected on the page", async () => {
    const element = await show(conditional);
    made[1].connectedWhileHidden = true;
    element.requestUpdate();
    await settle(element);

    expect(onPage(element)).toHaveLength(2);
    expect(showing(element)).toHaveLength(1);
  });

  it("hands them the new hass", async () => {
    const element = await show(conditional);
    const newer = fakeHass();

    element.hass = newer;
    await settle(element);

    expect(subscriptions[0].update).toHaveBeenCalledWith(newer);
  });

  it("stops reading them off the page, and starts again back on it", async () => {
    const element = await show(conditional);

    element.remove();
    expect(subscriptions[0].unsubscribe).toHaveBeenCalled();

    document.body.append(element);
    await settle(element);
    expect(subscriptions).toHaveLength(2);
  });

  it("shows the badge while edited, whatever they say", async () => {
    const element = await show(conditional, { preview: true });

    expect(showing(element)).toHaveLength(2);
  });

  it("shows a badge whose conditions cannot be read, and the rest of the row", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    window.loadCardHelpers = vi.fn(async () => ({
      ...helpers(),
      subscribeVisibility: () => {
        throw new Error("no timer for you");
      },
    }));

    const element = await show(conditional);

    expect(showing(element)).toHaveLength(2);
    error.mockRestore();
  });

  it("shows the badge on a Home Assistant that cannot read them for a card", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.loadCardHelpers = vi.fn(async () => helpers(false));

    const element = await show(conditional);

    expect(showing(element)).toHaveLength(2);
    warn.mockRestore();
  });
});

describe("without the card helpers", () => {
  it("says so in a card, instead of breaking", async () => {
    delete window.loadCardHelpers;

    const element = await show(TWO_BADGES);

    expect(element.hidden).toBe(false);
    expect(element.shadowRoot!.querySelector(".error")?.textContent).toContain(
      "badges_card.no_helpers",
    );
  });

  it("says so when the helpers cannot make badges", async () => {
    window.loadCardHelpers = vi.fn(async () => ({}) as CardHelpers);

    const element = await show(TWO_BADGES);

    expect(element.shadowRoot!.querySelector(".error")).not.toBeNull();
  });

  it("says so when loading them fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    window.loadCardHelpers = vi.fn(async () => {
      throw new Error("no helpers here");
    });

    const element = await show(TWO_BADGES);

    expect(element.shadowRoot!.querySelector(".error")?.textContent).toContain(
      "badges_card.load_failed",
    );
    error.mockRestore();
  });

  it("tries again back on the page, after loading them failed", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    window.loadCardHelpers = vi
      .fn<() => Promise<CardHelpers>>()
      .mockRejectedValueOnce(new Error("chunk did not load"))
      .mockResolvedValue(helpers());

    const element = await show(TWO_BADGES);
    element.remove();
    document.body.append(element);
    await settle(element);

    expect(element.shadowRoot!.querySelector(".error")).toBeNull();
    expect(onPage(element)).toHaveLength(2);
    error.mockRestore();
  });
});
