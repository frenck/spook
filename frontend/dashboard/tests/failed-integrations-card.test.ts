import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition, {
  OUTCOME_SHOWN_FOR,
} from "../src/elements/failed-integrations-card";
import { register } from "../src/registration";
import { failed, failedHass } from "./failed-hass";
import { settle } from "./repairs-hass";

const TAG = "spook-failed-integrations-card";

type CardElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  connectedWhileHidden: boolean;
  setConfig(config: Record<string, unknown>): void;
  getGridOptions(): Record<string, unknown>;
  updateComplete: Promise<boolean>;
};

const elementClass = () =>
  customElements.get(TAG) as unknown as {
    getStubConfig(): Record<string, unknown>;
    getConfigForm(): {
      schema: { name: string }[];
      computeLabel(schema: { name: string }, localize: unknown): string;
    };
  };

/** Puts the card on a page, the way a section does. */
const show = async (
  hass: HomeAssistant,
  config: Record<string, unknown> = {},
  { preview = false } = {},
): Promise<CardElement> => {
  const element = document.createElement(TAG) as CardElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.preview = preview;
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

const text = (element: CardElement, selector: string) =>
  [...element.shadowRoot!.querySelectorAll(selector)].map((found) =>
    found.textContent?.replace(/\s+/g, " ").trim(),
  );

const reloadButtons = (element: CardElement) => [
  ...element.shadowRoot!.querySelectorAll<HTMLButtonElement>("button.reload"),
];

const HUE = { "component.hue.title": "Philips Hue" };

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("in the card picker", () => {
  it("is listed with the tag the naming rule asks for, with a preview", () => {
    expect(window.customCards).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("starts with nothing to set", () => {
    expect(elementClass().getStubConfig()).toEqual({});
  });

  it("has a form for its options, named like the other cards'", () => {
    const form = elementClass().getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual([
      "title",
      "show_empty",
    ]);
    expect(
      form.computeLabel({ name: "show_empty" }, (key: string) => key),
    ).toBe(
      "component.spook.config_panel.failed_integrations_card.editor.show_empty.name",
    );
  });

  it("takes the whole width of a section, as high as the list is", async () => {
    const { hass } = failedHass();
    const element = await show(hass);

    expect(element.getGridOptions()).toEqual({
      columns: 12,
      rows: "auto",
      min_columns: 6,
    });
  });
});

describe("before Spook said anything", () => {
  it("is not there, not even asked to stay, like while Home Assistant starts", async () => {
    const { hass } = failedHass();
    const element = await show(hass, { show_empty: true });

    expect(element.hidden).toBe(true);
  });

  it("follows the new subscription once the connection is back", async () => {
    const { hass, report, reconnect } = failedHass();
    const element = await show(hass);
    report([failed()]);
    await settle(element);

    reconnect();
    await settle(element);
    report([failed()]);
    await settle(element);

    expect(element.hidden).toBe(false);
  });

  it("drops what it showed when the connection comes back", async () => {
    const { hass, report, reconnect } = failedHass();
    const element = await show(hass);
    report([failed()]);
    await settle(element);
    expect(element.hidden).toBe(false);

    reconnect();
    await settle(element);

    expect(element.hidden).toBe(true);
  });
});

describe("with nothing in trouble", () => {
  it("is not there", async () => {
    const { hass, report } = failedHass();
    const element = await show(hass);

    report([]);
    await settle(element);

    expect(element.hidden).toBe(true);
  });

  it("stays and says so when asked to", async () => {
    const { hass, report } = failedHass();
    const element = await show(hass, { show_empty: true });

    report([]);
    await settle(element);

    expect(element.hidden).toBe(false);
    expect(text(element, ".empty p")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.empty>",
    ]);
  });
});

describe("with integrations in trouble", () => {
  it("names the integration, and the entry only when it has more than one", async () => {
    const { hass, report } = failedHass({
      strings: { ...HUE, "component.shelly.title": "Shelly" },
    });
    const element = await show(hass);

    report([
      failed({
        entry_id: "1",
        domain: "shelly",
        title: "Porch",
        only_entry: false,
      }),
      failed({ entry_id: "2" }),
    ]);
    await settle(element);

    expect(text(element, ".name")).toEqual(["Philips Hue", "Shelly · Porch"]);
  });

  it("says what is wrong and since when", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-29T12:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);

    report([failed({ since: "2026-11-26T12:00:00+00:00" })]);
    await settle(element);

    expect(text(element, ".status")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.state.setup_retry> · 3 days ago",
    ]);
  });

  it("leaves since out when it cannot be told", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);

    report([failed({ state: "failed_unload" })]);
    await settle(element);

    expect(text(element, ".status")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.state.failed_unload>",
    ]);
  });

  it("says an entry whose integration did not load did not load", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);

    report([failed({ state: "not_loaded", reason: null })]);
    await settle(element);

    expect(text(element, ".status")[0]).toContain(
      "failed_integrations_card.state.not_loaded",
    );
  });

  it("gives the reason the way the integrations page does", async () => {
    const { hass, report } = failedHass({
      strings: {
        ...HUE,
        "component.hue.exceptions.wrong_firmware.message": "Update the bridge",
        "component.hue.config.error.cannot_connect": "Failed to connect",
      },
    });
    const element = await show(hass);

    report([
      failed({
        entry_id: "1",
        title: "A",
        reason: "Firmware 1.2",
        error_reason_translation_key: "wrong_firmware",
      }),
      failed({ entry_id: "2", title: "B", reason: "cannot_connect" }),
      failed({ entry_id: "3", title: "C", reason: "Timeout on 10.0.0.2" }),
      failed({ entry_id: "4", title: "D", reason: null }),
    ]);
    await settle(element);

    expect(text(element, ".reason")).toEqual([
      "Update the bridge",
      "Failed to connect",
      "Timeout on 10.0.0.2",
    ]);
    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("exceptions", [
      "hue",
    ]);
  });

  it("loads the strings of a reason that turns translated", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);
    report([failed({ reason: "Not there yet" })]);
    await settle(element);
    expect(hass.loadBackendTranslation).not.toHaveBeenCalledWith(
      "exceptions",
      expect.anything(),
    );

    report([
      failed({
        reason: "Firmware 1.2",
        error_reason_translation_domain: "homeassistant",
        error_reason_translation_key: "wrong_firmware",
      }),
    ]);
    await settle(element);

    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("exceptions", [
      "homeassistant",
    ]);
  });

  it("opens the integration in Settings when a row is selected", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);
    report([failed()]);
    await settle(element);
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (event) =>
      actions.push((event as CustomEvent).detail),
    );

    const link =
      element.shadowRoot!.querySelector<HTMLAnchorElement>("a.entry")!;
    expect(link.getAttribute("href")).toBe(
      "/config/integrations/integration/hue",
    );
    link.click();

    expect(actions).toEqual([
      {
        action: "tap",
        config: {
          tap_action: {
            action: "navigate",
            navigation_path: "/config/integrations/integration/hue",
          },
        },
      },
    ]);
  });

  it("shows the integration's icon from Home Assistant's brands", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);

    report([failed()]);
    await settle(element);

    expect(element.shadowRoot!.querySelector("img")!.getAttribute("src")).toBe(
      "/api/brands/integration/hue/icon.png?token=secret",
    );
  });

  it("tries an icon again once there is another token", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { hass, report, reconnect, setToken } = failedHass({ strings: HUE });
    const element = await show(hass);
    report([failed()]);
    await settle(element);

    // Asked with a token Home Assistant no longer takes, like right after
    // it restarted.
    element.shadowRoot!.querySelector("img")!.dispatchEvent(new Event("error"));
    await settle(element);
    expect(element.shadowRoot!.querySelector("img")).toBeNull();

    setToken("after");
    reconnect();
    report([failed()]);
    vi.advanceTimersByTime(60_000);
    await settle(element);

    expect(element.shadowRoot!.querySelector("img")!.getAttribute("src")).toBe(
      "/api/brands/integration/hue/icon.png?token=after",
    );
  });

  it("goes without the icon when Home Assistant hands out no token", async () => {
    const { hass, report } = failedHass({ strings: HUE, token: null });
    const element = await show(hass);

    report([failed()]);
    await settle(element);

    expect(element.shadowRoot!.querySelector("img")).toBeNull();
    expect(element.shadowRoot!.querySelector(".icon.fallback")).not.toBeNull();
  });
});

describe("reload", () => {
  it("is there for administrators, for what a reload can help", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);

    report([
      failed({ entry_id: "1", state: "setup_error" }),
      failed({ entry_id: "2", title: "B", state: "setup_retry" }),
      failed({ entry_id: "3", title: "C", state: "migration_error" }),
      failed({ entry_id: "4", title: "D", state: "failed_unload" }),
      // Its integration did not load: a reload sets up nothing new.
      failed({ entry_id: "5", title: "E", state: "not_loaded" }),
    ]);
    await settle(element);

    expect(reloadButtons(element)).toHaveLength(2);
  });

  it("is not there for a user without admin rights", async () => {
    const { hass, report } = failedHass({ admin: false, strings: HUE });
    const element = await show(hass);

    report([failed()]);
    await settle(element);

    expect(element.hidden).toBe(false);
    expect(reloadButtons(element)).toHaveLength(0);
    // Settings is not theirs to open either.
    expect(element.shadowRoot!.querySelector("a.entry")).toBeNull();
  });

  it("waits while Home Assistant tries it again", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);

    report([failed({ trying: true })]);
    await settle(element);

    expect(reloadButtons(element)[0].disabled).toBe(true);
    expect(text(element, ".status")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.trying>",
    ]);
  });

  it("reloads the way the integrations page does, and says it works again", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);
    report([failed()]);
    await settle(element);

    reloadButtons(element)[0].click();
    await settle(element);
    // It set up, so Spook says nothing is in trouble any more.
    report([]);
    await settle(element);

    expect(hass.callApi).toHaveBeenCalledWith(
      "POST",
      "config/config_entries/entry/abc/reload",
    );
    expect(element.hidden).toBe(false);
    expect(text(element, ".status")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.outcome.working>",
    ]);
    expect(reloadButtons(element)).toHaveLength(0);
  });

  it("lets the row go a moment after it works again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass);
    report([failed()]);
    await settle(element);
    reloadButtons(element)[0].click();
    await settle(element);
    report([]);
    await settle(element);
    expect(element.hidden).toBe(false);

    vi.advanceTimersByTime(OUTCOME_SHOWN_FOR);
    await settle(element);

    expect(element.hidden).toBe(true);
  });

  it("forgets it works again when the connection comes back", async () => {
    const { hass, report, reconnect } = failedHass({ strings: HUE });
    const element = await show(hass);
    report([failed()]);
    await settle(element);
    reloadButtons(element)[0].click();
    await settle(element);
    report([]);
    await settle(element);
    expect(element.hidden).toBe(false);

    reconnect();
    await settle(element);

    expect(element.hidden).toBe(true);
  });

  it("keeps the row while the reload is under way, even once it set up", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    let answer: (value: { require_restart: boolean }) => void = () => {};
    vi.mocked(hass.callApi).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    const element = await show(hass);
    report([failed()]);
    await settle(element);

    reloadButtons(element)[0].click();
    await settle(element);
    // Set up before Home Assistant answered the reload.
    report([]);
    await settle(element);

    expect(element.hidden).toBe(false);
    expect(text(element, ".status")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.trying>",
    ]);

    answer({ require_restart: false });
    await settle(element);

    expect(text(element, ".status")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.outcome.working>",
    ]);
  });

  it("does not bring an outcome from before a reconnect back", async () => {
    const { hass, report, reconnect } = failedHass({ strings: HUE });
    const element = await show(hass);
    report([failed()]);
    await settle(element);
    reloadButtons(element)[0].click();
    await settle(element);
    report([]);
    await settle(element);

    reconnect();
    await settle(element);
    // It failed again since, and Spook says so right after.
    report([failed()]);
    await settle(element);

    expect(text(element, ".status")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.state.setup_retry>",
    ]);
    expect(reloadButtons(element)).toHaveLength(1);
  });

  it("says so when it is still not working", async () => {
    const { hass, report } = failedHass({
      strings: HUE,
      entryStateAfterReload: "setup_retry",
    });
    const element = await show(hass);
    report([failed()]);
    await settle(element);

    reloadButtons(element)[0].click();
    await settle(element);

    expect(text(element, ".status")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.outcome.still_failing>",
    ]);
  });

  it("says so when Home Assistant refuses", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    vi.mocked(hass.callApi).mockRejectedValueOnce(new Error("401"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const element = await show(hass);
    report([failed()]);
    await settle(element);

    reloadButtons(element)[0].click();
    await settle(element);

    expect(text(element, ".status")).toEqual([
      "<component.spook.config_panel.failed_integrations_card.outcome.refused>",
    ]);
  });

  it("does nothing in a preview", async () => {
    const { hass, report } = failedHass({ strings: HUE });
    const element = await show(hass, {}, { preview: true });
    report([failed()]);
    await settle(element);

    reloadButtons(element)[0].click();
    await settle(element);

    expect(hass.callApi).not.toHaveBeenCalled();
  });
});
