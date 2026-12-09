import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/template-badge";
import { register } from "../src/registration";
import { settle } from "./repairs-hass";

const TAG = "spook-template-badge";
const TEMPERATURE = "sensor.living_room_temperature";

type BadgeElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

// What Home Assistant's own badge is handed. In a test it is a plain
// element: what matters is what it gets.
type CoreBadge = HTMLElement & {
  type: string;
  label?: string;
  iconOnly: boolean;
  accessibleLabel?: string;
};

interface RenderMessage {
  type: string;
  template: string;
  variables: Record<string, unknown>;
  strict: boolean;
  report_errors: boolean;
}

interface ConfigForm {
  schema: {
    name: string;
    selector?: Record<string, unknown>;
    schema?: { name: string; selector?: Record<string, unknown> }[];
  }[];
  computeLabel(schema: { name: string }, localize: unknown): string | undefined;
}

const elementClass = () =>
  customElements.get(TAG) as unknown as {
    getStubConfig(
      hass: HomeAssistant,
      entities?: string[],
    ): Record<string, unknown>;
    getConfigForm(): ConfigForm;
  };

const sensor: HassEntity = {
  entity_id: TEMPERATURE,
  state: "21.5",
  attributes: { friendly_name: "Living room", unit_of_measurement: "°C" },
  last_changed: "2026-12-08T12:00:00+00:00",
  last_updated: "2026-12-08T12:00:00+00:00",
};

/**
 * A connection that takes `render_template` subscriptions the way Home
 * Assistant does, and lets a test send what it would send.
 */
const fakeConnection = () => {
  const subscriptions: {
    message: RenderMessage;
    send: (event: Record<string, unknown>) => void;
    unsubscribe: ReturnType<typeof vi.fn>;
  }[] = [];
  let refusal: Error | undefined;

  const subscribeMessage = vi.fn(
    async (
      callback: (event: Record<string, unknown>) => void,
      message: RenderMessage,
    ) => {
      if (refusal) {
        throw refusal;
      }

      const unsubscribe = vi.fn(async () => {});
      subscriptions.push({ message, send: callback, unsubscribe });
      return unsubscribe;
    },
  );

  return {
    subscriptions,
    subscribeMessage,
    refuse: (error: Error) => {
      refusal = error;
    },
  };
};

const show = async (
  config: Record<string, unknown>,
  { preview = false, connection = fakeConnection() } = {},
) => {
  const element = document.createElement(TAG) as BadgeElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.preview = preview;
  const hass = fakeHass({
    states: { [TEMPERATURE]: sensor },
    user: { id: "1", name: "Frenck", is_admin: false },
  });
  hass.connection.subscribeMessage =
    connection.subscribeMessage as unknown as HomeAssistant["connection"]["subscribeMessage"];
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return { element, connection };
};

/** Sends what Home Assistant would send to the newest subscription. */
const send = async (
  element: BadgeElement,
  connection: ReturnType<typeof fakeConnection>,
  event: Record<string, unknown>,
) => {
  connection.subscriptions[connection.subscriptions.length - 1].send(event);
  await settle(element);
};

const badgeOf = (element: BadgeElement) =>
  element.shadowRoot!.querySelector("ha-badge") as CoreBadge | null;
const iconOf = (element: BadgeElement) =>
  element.shadowRoot!.querySelector("ha-icon") as
    (HTMLElement & { icon?: string }) | null;
const colourOf = (element: BadgeElement) =>
  badgeOf(element)!.style.getPropertyValue("--badge-color");
const textOf = (element: BadgeElement) => badgeOf(element)!.textContent?.trim();

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("the template badge", () => {
  it("is listed in the badge picker, with a preview", () => {
    expect(window.customBadges).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("asks Home Assistant once for all of its templates", async () => {
    const { element, connection } = await show({
      entity: TEMPERATURE,
      icon: "mdi:thermometer",
      color: "{{ 'red' if states(entity) | float > 20 else 'blue' }}",
      content: "{{ states(entity) }} °C",
      label: "Living room",
    });

    expect(connection.subscribeMessage).toHaveBeenCalledOnce();
    const message = connection.subscriptions[0].message;
    expect(message.type).toBe("render_template");
    expect(message.template).toContain("{% set spook_color %}");
    expect(message.template).toContain("{% set spook_content %}");
    expect(message.variables).toMatchObject({
      entity: TEMPERATURE,
      area: "",
      user: "Frenck",
    });
    expect(message.strict).toBe(true);
    expect(message.report_errors).toBe(false);

    await send(element, connection, {
      result: {
        icon: "mdi:thermometer",
        color: "red",
        content: "21.5 °C",
        label: "Living room",
      },
    });

    expect(iconOf(element)!.icon).toBe("mdi:thermometer");
    expect(colourOf(element)).toBe("var(--red-color)");
    expect(textOf(element)).toBe("21.5 °C");
    expect(badgeOf(element)!.label).toBe("Living room");
    expect(element.hidden).toBe(false);
  });

  it("follows each new result", async () => {
    const { element, connection } = await show({ content: "{{ x }}" });

    await send(element, connection, { result: { content: "one" } });
    expect(textOf(element)).toBe("one");

    await send(element, connection, { result: { content: "two" } });
    expect(textOf(element)).toBe("two");
    expect(connection.subscribeMessage).toHaveBeenCalledOnce();
  });

  it("asks nothing for plain text", async () => {
    const { element, connection } = await show({
      icon: "mdi:sofa",
      content: "Living room",
      color: "#ff9800",
    });

    expect(connection.subscribeMessage).not.toHaveBeenCalled();
    expect(iconOf(element)!.icon).toBe("mdi:sofa");
    expect(textOf(element)).toBe("Living room");
    expect(colourOf(element)).toBe("#ff9800");
  });

  it("is only an icon without a text", async () => {
    const { element } = await show({
      entity: TEMPERATURE,
      icon: "mdi:sofa",
      label: "Never shown",
    });

    expect(badgeOf(element)!.iconOnly).toBe(true);
    expect(badgeOf(element)!.label).toBeUndefined();
    expect(badgeOf(element)!.accessibleLabel).toBe("Never shown");
  });

  it("names its icon when it is only an icon and no button", async () => {
    const { element } = await show({ icon: "mdi:sofa", label: "Sofa" });

    expect(badgeOf(element)!.type).toBe("badge");
    expect(iconOf(element)!.getAttribute("role")).toBe("img");
    expect(iconOf(element)!.getAttribute("aria-label")).toBe("Sofa");

    document.body.replaceChildren();
    const picture = await show({ picture: "/local/sofa.png", label: "Sofa" });
    expect(
      picture.element.shadowRoot!.querySelector("img")!.getAttribute("alt"),
    ).toBe("Sofa");
  });

  it("leaves naming a button to Home Assistant's badge", async () => {
    const { element } = await show({
      entity: TEMPERATURE,
      icon: "mdi:sofa",
      label: "Sofa",
    });

    expect(badgeOf(element)!.accessibleLabel).toBe("Sofa");
    expect(iconOf(element)!.hasAttribute("aria-label")).toBe(false);
  });

  it("shows a picture in place of the icon", async () => {
    const { element } = await show({
      icon: "mdi:sofa",
      picture: "/local/ghost.png",
    });

    const picture = element.shadowRoot!.querySelector("img")!;
    expect(picture.getAttribute("slot")).toBe("icon");
    expect(picture.getAttribute("src")).toBe("/local/ghost.png");
    expect(iconOf(element)).toBeNull();
  });

  it("shows its icon for a person without a picture", async () => {
    const { element, connection } = await show({
      entity: "person.frenck",
      icon: "mdi:account",
      picture: "{{ state_attr(entity, 'entity_picture') }}",
    });

    // A block renders a missing attribute as None.
    await send(element, connection, {
      result: { icon: "mdi:account", picture: "None" },
    });

    expect(element.shadowRoot!.querySelector("img")).toBeNull();
    expect(iconOf(element)?.icon).toBe("mdi:account");
  });

  it("is gone while visible renders a no, and comes back", async () => {
    const { element, connection } = await show({
      content: "Open",
      visible: "{{ is_state('binary_sensor.window', 'on') }}",
    });
    const changes: boolean[] = [];
    element.addEventListener("badge-visibility-changed", (event) => {
      changes.push((event as CustomEvent<{ value: boolean }>).detail.value);
    });

    await send(element, connection, {
      result: { content: "Open", visible: "True" },
    });
    expect(element.hidden).toBe(false);

    await send(element, connection, {
      result: { content: "Open", visible: "False" },
    });
    expect(element.hidden).toBe(true);
    // Still subscribed, so it can come back.
    expect(connection.subscriptions[0].unsubscribe).not.toHaveBeenCalled();

    await send(element, connection, {
      result: { content: "Open", visible: "True" },
    });
    expect(element.hidden).toBe(false);
    expect(changes).toEqual([true, false, true]);
  });

  it("stays connected while hidden, so Home Assistant keeps it", async () => {
    const { element } = await show({ content: "{{ x }}" });

    expect(
      (element as BadgeElement & { connectedWhileHidden: boolean })
        .connectedWhileHidden,
    ).toBe(true);
  });

  it("is gone until the first result, and when it would be empty", async () => {
    const { element, connection } = await show({ content: "{{ x }}" });
    expect(element.hidden).toBe(true);

    await send(element, connection, { result: { content: "" } });
    expect(element.hidden).toBe(true);
  });

  it("shows nothing broken on a dashboard when the template fails", async () => {
    const connection = fakeConnection();
    connection.refuse(new Error("TemplateSyntaxError: unexpected '}'"));
    const { element } = await show({ content: "{{ x }" }, { connection });

    expect(element.hidden).toBe(true);
    expect(badgeOf(element)).toBeNull();
  });

  it("says what went wrong in the editor's preview", async () => {
    const connection = fakeConnection();
    connection.refuse(new Error("TemplateSyntaxError: unexpected '}'"));
    const { element } = await show(
      { content: "{{ x }" },
      { preview: true, connection },
    );

    expect(element.hidden).toBe(false);
    expect(badgeOf(element)!.classList.contains("error")).toBe(true);
    expect(textOf(element)).toBe("TemplateSyntaxError: unexpected '}'");
  });

  it("asks for errors in the preview only, and shows them until fixed", async () => {
    const { element, connection } = await show(
      { content: "{{ states(entity) }}" },
      { preview: true },
    );
    expect(connection.subscriptions[0].message.report_errors).toBe(true);

    await send(element, connection, {
      error: "UndefinedError: 'nope' is undefined",
      level: "ERROR",
    });
    expect(textOf(element)).toBe("UndefinedError: 'nope' is undefined");

    // A warning renders fine, and is not an error.
    await send(element, connection, { error: "deprecated", level: "WARNING" });
    expect(textOf(element)).toBe("UndefinedError: 'nope' is undefined");

    await send(element, connection, { result: { content: "21.5" } });
    expect(textOf(element)).toBe("21.5");
  });

  it("stops when it leaves the page, and asks again when it is back", async () => {
    const { element, connection } = await show({ content: "{{ x }}" });

    element.remove();
    await settle();
    expect(connection.subscriptions[0].unsubscribe).toHaveBeenCalledOnce();

    document.body.append(element);
    await settle(element);
    expect(connection.subscribeMessage).toHaveBeenCalledTimes(2);
  });

  it("hears only the newest subscription of the same templates", async () => {
    const { element, connection } = await show({ content: "{{ x }}" });

    element.remove();
    document.body.append(element);
    await settle(element);
    expect(connection.subscriptions).toHaveLength(2);

    // The old one, not stopped yet, still says something.
    connection.subscriptions[0].send({ result: { content: "old" } });
    await settle(element);
    expect(badgeOf(element)).toBeNull();

    await send(element, connection, { result: { content: "new" } });
    expect(textOf(element)).toBe("new");
  });

  it("asks again for a changed template, and stops the old one", async () => {
    const { element, connection } = await show({ content: "{{ x }}" });

    element.setConfig({ type: `custom:${TAG}`, content: "{{ y }}" });
    await settle(element);

    expect(connection.subscriptions[0].unsubscribe).toHaveBeenCalledOnce();
    expect(connection.subscriptions[1].message.template).toContain("{{ y }}");
  });

  it("drops what the old templates said on a dashboard", async () => {
    const { element, connection } = await show({ content: "{{ x }}" });
    await send(element, connection, { result: { content: "Kitchen" } });

    element.setConfig({ type: `custom:${TAG}`, content: "{{ y }}" });
    await settle(element);

    expect(element.hidden).toBe(true);
    expect(badgeOf(element)).toBeNull();
  });

  it("keeps the preview while the templates change in the editor", async () => {
    const { element, connection } = await show(
      { content: "{{ x }}" },
      { preview: true },
    );
    await send(element, connection, { result: { content: "Kitchen" } });

    element.setConfig({ type: `custom:${TAG}`, content: "{{ y }}" });
    await settle(element);

    expect(textOf(element)).toBe("Kitchen");
  });

  it("does not ask again for a new hass", async () => {
    const { element, connection } = await show({ content: "{{ x }}" });

    element.hass = { ...element.hass! };
    await settle(element);

    expect(connection.subscribeMessage).toHaveBeenCalledOnce();
  });

  it("opens more info of its entity when tapped", async () => {
    const { element } = await show({
      entity: TEMPERATURE,
      icon: "mdi:sofa",
      content: "Sofa",
    });
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (event) => {
      actions.push((event as CustomEvent).detail);
    });

    expect(badgeOf(element)!.type).toBe("button");
    badgeOf(element)!.click();

    expect(actions).toEqual([
      {
        action: "tap",
        config: {
          entity: TEMPERATURE,
          tap_action: { action: "more-info" },
          hold_action: undefined,
        },
      },
    ]);
  });

  it("is no button without an entity or an action", async () => {
    const { element } = await show({ content: "Sofa" });

    expect(badgeOf(element)!.type).toBe("badge");
  });

  it("does its hold action on a long press, and no tap after it", async () => {
    vi.useFakeTimers();
    try {
      const element = document.createElement(TAG) as BadgeElement;
      element.setConfig({
        type: `custom:${TAG}`,
        entity: TEMPERATURE,
        content: "Sofa",
        hold_action: { action: "navigate", navigation_path: "/lovelace/sofa" },
      });
      element.hass = fakeHass({ states: { [TEMPERATURE]: sensor } });
      document.body.append(element);
      await element.updateComplete;

      const actions: string[] = [];
      element.addEventListener("hass-action", (event) => {
        actions.push((event as CustomEvent).detail.action);
      });

      const badge = badgeOf(element)!;
      badge.dispatchEvent(new PointerEvent("pointerdown", { button: 0 }));
      vi.advanceTimersByTime(600);
      badge.dispatchEvent(new Event("pointerup"));
      badge.click();

      // A short press is a tap again.
      badge.dispatchEvent(new PointerEvent("pointerdown", { button: 0 }));
      vi.advanceTimersByTime(100);
      badge.dispatchEvent(new Event("pointerup"));
      badge.click();

      expect(actions).toEqual(["hold", "tap"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds with the main button only", async () => {
    vi.useFakeTimers();
    try {
      const element = document.createElement(TAG) as BadgeElement;
      element.setConfig({
        type: `custom:${TAG}`,
        content: "Sofa",
        hold_action: { action: "toggle" },
      });
      element.hass = fakeHass({ states: { [TEMPERATURE]: sensor } });
      document.body.append(element);
      await element.updateComplete;

      const actions: string[] = [];
      element.addEventListener("hass-action", (event) => {
        actions.push((event as CustomEvent).detail.action);
      });

      const badge = badgeOf(element)!;
      for (const button of [1, 2]) {
        badge.dispatchEvent(new PointerEvent("pointerdown", { button }));
        vi.advanceTimersByTime(600);
        badge.dispatchEvent(new PointerEvent("pointerup", { button }));
      }
      expect(actions).toEqual([]);

      badge.dispatchEvent(new PointerEvent("pointerdown", { button: 0 }));
      vi.advanceTimersByTime(600);
      expect(actions).toEqual(["hold"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("taps after a hold off the badge, once its hold action is gone", async () => {
    vi.useFakeTimers();
    try {
      const element = document.createElement(TAG) as BadgeElement;
      element.setConfig({
        type: `custom:${TAG}`,
        content: "Sofa",
        tap_action: { action: "toggle" },
        hold_action: { action: "toggle" },
      });
      element.hass = fakeHass({ states: { [TEMPERATURE]: sensor } });
      document.body.append(element);
      await element.updateComplete;

      const actions: string[] = [];
      element.addEventListener("hass-action", (event) => {
        actions.push((event as CustomEvent).detail.action);
      });

      // Held, and let go elsewhere: no click follows.
      badgeOf(element)!.dispatchEvent(
        new PointerEvent("pointerdown", { button: 0 }),
      );
      vi.advanceTimersByTime(600);
      element.setConfig({
        type: `custom:${TAG}`,
        content: "Sofa",
        tap_action: { action: "toggle" },
      });
      await element.updateComplete;

      const badge = badgeOf(element)!;
      badge.dispatchEvent(new PointerEvent("pointerdown", { button: 0 }));
      badge.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
      badge.click();
      expect(actions).toEqual(["hold", "tap"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a hold that is under way when the editor opens", async () => {
    vi.useFakeTimers();
    try {
      const element = document.createElement(TAG) as BadgeElement;
      element.setConfig({
        type: `custom:${TAG}`,
        content: "Sofa",
        hold_action: { action: "toggle" },
      });
      element.hass = fakeHass({ states: { [TEMPERATURE]: sensor } });
      document.body.append(element);
      await element.updateComplete;

      const actions: string[] = [];
      element.addEventListener("hass-action", (event) => {
        actions.push((event as CustomEvent).detail.action);
      });

      badgeOf(element)!.dispatchEvent(
        new PointerEvent("pointerdown", { button: 0 }),
      );
      element.preview = true;
      await element.updateComplete;
      vi.advanceTimersByTime(600);
      expect(actions).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("taps by keyboard after a hold that ended off the badge", async () => {
    vi.useFakeTimers();
    try {
      const element = document.createElement(TAG) as BadgeElement;
      element.setConfig({
        type: `custom:${TAG}`,
        entity: TEMPERATURE,
        content: "Sofa",
        hold_action: { action: "toggle" },
      });
      element.hass = fakeHass({ states: { [TEMPERATURE]: sensor } });
      document.body.append(element);
      await element.updateComplete;

      const actions: string[] = [];
      element.addEventListener("hass-action", (event) => {
        actions.push((event as CustomEvent).detail.action);
      });

      // Held, then let go somewhere else: no click reaches the badge.
      const badge = badgeOf(element)!;
      badge.dispatchEvent(new PointerEvent("pointerdown", { button: 0 }));
      vi.advanceTimersByTime(600);
      badge.dispatchEvent(new PointerEvent("pointerleave"));

      badge.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(actions).toEqual(["hold", "tap"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds by keyboard on a badge with only a hold action", async () => {
    const { element } = await show({
      content: "Sofa",
      hold_action: { action: "toggle" },
    });
    const actions: string[] = [];
    element.addEventListener("hass-action", (event) => {
      actions.push((event as CustomEvent).detail.action);
    });

    badgeOf(element)!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter" }),
    );

    expect(badgeOf(element)!.type).toBe("button");
    expect(actions).toEqual(["hold"]);
  });

  it("takes a blank hold action as none", async () => {
    const { element } = await show({ content: "Sofa", hold_action: null });

    expect(badgeOf(element)!.type).toBe("badge");
  });

  it("drops a pending hold when the options change", async () => {
    vi.useFakeTimers();
    try {
      const element = document.createElement(TAG) as BadgeElement;
      const config = {
        type: `custom:${TAG}`,
        content: "Sofa",
        hold_action: { action: "toggle" },
      };
      element.setConfig(config);
      element.hass = fakeHass({ states: { [TEMPERATURE]: sensor } });
      document.body.append(element);
      await element.updateComplete;

      const actions: string[] = [];
      element.addEventListener("hass-action", (event) => {
        actions.push((event as CustomEvent).detail.action);
      });

      badgeOf(element)!.dispatchEvent(
        new PointerEvent("pointerdown", { button: 0 }),
      );
      element.setConfig({ ...config, hold_action: { action: "none" } });
      vi.advanceTimersByTime(600);

      expect(actions).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does nothing when pressed in a preview", async () => {
    const { element } = await show(
      { entity: TEMPERATURE, content: "Sofa" },
      { preview: true },
    );

    expect(badgeOf(element)!.type).toBe("badge");
  });

  it("refuses an option that is no text", () => {
    const element = document.createElement(TAG) as BadgeElement;

    expect(() =>
      element.setConfig({ type: TAG, content: { nested: true } }),
    ).toThrow("content must be text or a template");
    expect(() => element.setConfig({ type: TAG, entity: 42 })).toThrow(
      "entity must be text",
    );
    expect(() =>
      element.setConfig({ type: TAG, visible: false, content: 3 }),
    ).not.toThrow();
  });

  it("starts in the picker with a sensor and its state", () => {
    const hass = fakeHass({ states: { [TEMPERATURE]: sensor } });

    expect(elementClass().getStubConfig(hass)).toEqual({
      entity: TEMPERATURE,
      icon: "mdi:ghost",
      content: "{{ states(entity, with_unit=True) }}",
    });
  });

  it("edits every template with Home Assistant's template field", () => {
    const form = elementClass().getConfigForm();
    const templates = form.schema.filter(
      (field) => field.selector && "template" in field.selector,
    );

    expect(templates.map((field) => field.name)).toEqual([
      "content",
      "label",
      "icon",
      "color",
      "picture",
      "visible",
    ]);
  });

  it("labels its own fields with Spook's strings, the rest with core's", () => {
    const form = elementClass().getConfigForm();
    const localize = (key: string) => `<${key}>`;

    expect(form.computeLabel({ name: "visible" }, localize)).toBe(
      "<component.spook.config_panel.template_badge.editor.visible.name>",
    );
    expect(form.computeLabel({ name: "entity" }, localize)).toBeUndefined();
  });
});
