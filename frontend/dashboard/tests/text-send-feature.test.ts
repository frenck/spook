import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/text-send-feature";
import { register } from "../src/registration";

const TAG = "spook-text-send-feature";

// What a feature element is to the card that holds it.
type FeatureElement = HTMLElement & {
  hass?: HomeAssistant;
  context?: { entity_id?: string; area_id?: string };
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

const entity = (
  entityId: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id: entityId,
  state,
  attributes,
  last_changed: "",
  last_updated: "",
});

const GREETING = entity("text.greeting", "Hello", { min: 0, max: 100 });
const SHOPPING = entity("todo.shopping", "3", { supported_features: 15 });
const PHONE = entity("notify.phone", "unknown");
const KITCHEN = entity("assist_satellite.kitchen", "idle", {
  supported_features: 1,
});

const hassWith = (
  entities: HassEntity[],
  callService = vi.fn().mockResolvedValue({}),
) =>
  fakeHass({
    states: Object.fromEntries(
      entities.map((stateObj) => [stateObj.entity_id, stateObj]),
    ),
    callService,
  });

/** Puts the feature on a page, the way a tile does. */
const show = async (
  hass: HomeAssistant,
  entityId: string,
): Promise<FeatureElement> => {
  const element = document.createElement(TAG) as FeatureElement;
  element.setConfig({ type: `custom:${TAG}` });
  element.hass = hass;
  element.context = { entity_id: entityId };
  document.body.append(element);
  await element.updateComplete;
  return element;
};

const parts = (element: FeatureElement) => {
  const root = element.shadowRoot!;
  return {
    input: root.querySelector("input"),
    button: root.querySelector("button"),
    form: root.querySelector("form"),
    refusal: root.querySelector(".refusal"),
  };
};

const type = async (element: FeatureElement, text: string) => {
  const { input } = parts(element);
  input!.value = text;
  input!.dispatchEvent(new InputEvent("input"));
  await element.updateComplete;
};

/** Presses Enter in the box: the browser submits the form. */
const send = async (element: FeatureElement) => {
  parts(element).form!.requestSubmit();
  await element.updateComplete;
  // The call, and the render after it.
  await new Promise((resolve) => setTimeout(resolve));
  await element.updateComplete;
};

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("in the features editor", () => {
  const isSupported = definition.isSupported!;
  const hass = hassWith([
    GREETING,
    SHOPPING,
    PHONE,
    KITCHEN,
    entity("todo.read_only", "1", { supported_features: 0 }),
    entity("media_player.kitchen", "idle"),
  ]);

  it("is listed with the tag the naming rule asks for, without an editor", () => {
    expect(window.customCardFeatures).toContainEqual(
      expect.objectContaining({ type: TAG, configurable: false }),
    );
  });

  it("is offered on a tile of an entity that takes text", () => {
    for (const stateObj of [GREETING, SHOPPING, PHONE, KITCHEN]) {
      expect(isSupported(hass, { entity_id: stateObj.entity_id })).toBe(true);
    }
  });

  it("is not offered where it could only fail, or on an area", () => {
    expect(isSupported(hass, { entity_id: "todo.read_only" })).toBe(false);
    expect(isSupported(hass, { entity_id: "media_player.kitchen" })).toBe(
      false,
    );
    expect(isSupported(hass, { entity_id: "text.gone" })).toBe(false);
    expect(isSupported(hass, { area_id: "kitchen" })).toBe(false);
  });
});

describe("on a text entity", () => {
  it("shows the value it holds, with nothing to set yet", async () => {
    const { input, button } = parts(
      await show(hassWith([GREETING]), GREETING.entity_id),
    );

    expect(input!.value).toBe("Hello");
    expect(input!.type).toBe("text");
    expect(button!.disabled).toBe(true);
  });

  it("sets what was typed, and shows the entity's value after", async () => {
    const hass = hassWith([GREETING]);
    const element = await show(hass, GREETING.entity_id);

    await type(element, "Boo");
    expect(parts(element).button!.disabled).toBe(false);
    await send(element);

    expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
      "text",
      "set_value",
      { value: "Boo" },
      { entity_id: "text.greeting" },
    );

    element.hass = hassWith([{ ...GREETING, state: "Boo" }]);
    await element.updateComplete;
    expect(parts(element).input!.value).toBe("Boo");
  });

  it("may set an empty value, when the entity takes one", async () => {
    const hass = hassWith([GREETING]);
    const element = await show(hass, GREETING.entity_id);

    await type(element, "");
    await send(element);

    expect(hass.callService).toHaveBeenCalledWith(
      "text",
      "set_value",
      { value: "" },
      { entity_id: "text.greeting" },
    );
  });

  it("keeps a password masked", async () => {
    const secret = entity("text.door_code", "1234", { mode: "password" });
    const { input } = parts(await show(hassWith([secret]), secret.entity_id));

    expect(input!.type).toBe("password");
  });

  it("does not send what the entity would refuse, and says why", async () => {
    const pin = entity("input_text.pin", "1234", {
      min: 4,
      max: 6,
      pattern: "[0-9]+$",
    });
    const hass = hassWith([pin]);
    const element = await show(hass, pin.entity_id);

    await type(element, "12");
    expect(parts(element).refusal!.textContent!.trim()).toBe(
      "<component.spook.config_panel.text_send_feature.refused.too_short>",
    );
    expect(parts(element).button!.disabled).toBe(true);
    expect(parts(element).input!.getAttribute("aria-invalid")).toBe("true");

    await type(element, "12ab");
    expect(parts(element).refusal!.textContent).toContain("refused.pattern");

    await send(element);
    expect(hass.callService).not.toHaveBeenCalled();

    await type(element, "123456");
    expect(parts(element).refusal).toBeNull();
    await send(element);
    expect(hass.callService).toHaveBeenCalledOnce();
  });

  it("takes back what was typed on Escape", async () => {
    const element = await show(hassWith([GREETING]), GREETING.entity_id);

    await type(element, "Boo");
    parts(element).input!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape" }),
    );
    await element.updateComplete;

    expect(parts(element).input!.value).toBe("Hello");
  });

  it("shows an empty box while it has no value", async () => {
    const unknown = { ...GREETING, state: "unknown" };
    const { input } = parts(await show(hassWith([unknown]), unknown.entity_id));

    expect(input!.value).toBe("");
  });
});

describe("on what takes a message", () => {
  it.each([
    [SHOPPING, "todo", "add_item", "item"],
    [PHONE, "notify", "send_message", "message"],
    [KITCHEN, "assist_satellite", "announce", "message"],
  ])(
    "sends it to %s, and empties for the next one",
    async (stateObj, domain, service, field) => {
      const hass = hassWith([stateObj]);
      const element = await show(hass, stateObj.entity_id);

      expect(parts(element).button!.disabled).toBe(true);
      await type(element, "Milk");
      await send(element);

      expect(hass.callService).toHaveBeenCalledExactlyOnceWith(
        domain,
        service,
        { [field]: "Milk" },
        { entity_id: stateObj.entity_id },
      );
      expect(parts(element).input!.value).toBe("");
    },
  );

  it("sends nothing but spaces", async () => {
    const hass = hassWith([PHONE]);
    const element = await show(hass, PHONE.entity_id);

    await type(element, "   ");
    await send(element);

    expect(parts(element).button!.disabled).toBe(true);
    expect(hass.callService).not.toHaveBeenCalled();
  });

  it("keeps the text when it fails, to try again", async () => {
    const hass = hassWith(
      [PHONE],
      vi.fn().mockRejectedValue(new Error("Nope")),
    );
    const element = await show(hass, PHONE.entity_id);

    await type(element, "Dinner is ready");
    await send(element);

    expect(parts(element).input!.value).toBe("Dinner is ready");
    expect(parts(element).form!.classList.contains("invalid")).toBe(true);
    expect(parts(element).button!.disabled).toBe(false);
  });

  it("sends once, however often Enter is pressed while it goes", async () => {
    let answer: () => void = () => {};
    const hass = hassWith(
      [PHONE],
      vi.fn(
        () =>
          new Promise<void>((resolve) => {
            answer = resolve;
          }),
      ),
    );
    const element = await show(hass, PHONE.entity_id);

    await type(element, "Hello");
    await send(element);
    expect(parts(element).button!.disabled).toBe(true);
    expect(parts(element).input!.readOnly).toBe(true);
    await send(element);

    answer();
    await send(element);
    expect(hass.callService).toHaveBeenCalledOnce();
  });

  it("keeps the text through Escape while it goes, to try again", async () => {
    let fail: () => void = () => {};
    const hass = hassWith(
      [PHONE],
      vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = () => reject(new Error("Nope"));
          }),
      ),
    );
    const element = await show(hass, PHONE.entity_id);

    await type(element, "Hello");
    await send(element);
    parts(element).input!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape" }),
    );

    fail();
    await send(element);
    expect(parts(element).input!.value).toBe("Hello");
    expect(parts(element).button!.disabled).toBe(false);
  });

  it("is greyed out while the entity is unavailable", async () => {
    const gone = { ...PHONE, state: "unavailable" };
    const { input, button } = parts(
      await show(hassWith([gone]), gone.entity_id),
    );

    expect(input!.disabled).toBe(true);
    expect(button!.disabled).toBe(true);
  });
});

describe("on the tile", () => {
  it("keeps a tap on the box away from the tile's own tap action", async () => {
    const element = await show(hassWith([PHONE]), PHONE.entity_id);
    const tapped = vi.fn();
    document.body.addEventListener("click", tapped);

    parts(element).input!.click();

    expect(tapped).not.toHaveBeenCalled();
    document.body.removeEventListener("click", tapped);
  });

  it("shows nothing on an entity that takes no text", async () => {
    const element = await show(
      hassWith([entity("light.ceiling", "on")]),
      "light.ceiling",
    );

    expect(parts(element).form).toBeNull();
  });
});
