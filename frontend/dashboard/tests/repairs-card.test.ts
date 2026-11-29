import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/repairs-card";
import { register } from "../src/registration";
import { issue, repairsHass, settle } from "./repairs-hass";

const TAG = "spook-repairs-card";

type CardElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  connectedWhileHidden: boolean;
  setConfig(config: Record<string, unknown>): void;
  getGridOptions(): Record<string, unknown>;
  updateComplete: Promise<boolean>;
};

interface ConfigForm {
  schema: {
    name: string;
    selector: Record<string, { options?: { value: string; label: string }[] }>;
  }[];
  computeLabel(schema: { name: string }, localize: unknown): string;
}

const elementClass = () =>
  customElements.get(TAG) as unknown as {
    getStubConfig(): Record<string, unknown>;
    getConfigForm(): Promise<ConfigForm>;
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

const titles = (element: CardElement) =>
  [...element.shadowRoot!.querySelectorAll(".title")].map((title) =>
    title.textContent?.trim(),
  );

const titleOf = (key: string, domain = "spook") =>
  `<component.${domain}.issues.${key}.title {"automation":"Lights"}>`;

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

  it("starts with at most five, worst first", () => {
    expect(elementClass().getStubConfig()).toEqual({
      issues: "all",
      max_issues: 5,
    });
  });

  it("has a form for its options, in Spook's own words", async () => {
    const { hass } = repairsHass();
    await show(hass);
    const form = await elementClass().getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual([
      "title",
      "issues",
      "max_issues",
      "show_empty",
    ]);
    expect(form.schema[1].selector.select.options).toEqual([
      {
        value: "all",
        label: "<component.spook.config_panel.repairs_card.issues.all>",
      },
      {
        value: "spook",
        label: "<component.spook.config_panel.repairs_card.issues.spook>",
      },
    ]);
    expect(
      form.computeLabel({ name: "show_empty" }, (key: string) => key),
    ).toBe("component.spook.config_panel.repairs_card.editor.show_empty.name");
  });

  it("labels the choices with the strings it just loaded", async () => {
    // The `hass` the card was drawn with has none of Spook's strings yet.
    const { hass } = repairsHass();
    await show(hass);
    hass.localize = vi.fn(() => "");
    hass.loadBackendTranslation = vi.fn(async () =>
      vi.fn((key: string) => `<${key}>`),
    );

    const form = await elementClass().getConfigForm();

    expect(form.schema[1].selector.select.options?.[1]).toEqual({
      value: "spook",
      label: "<component.spook.config_panel.repairs_card.issues.spook>",
    });
  });

  it("takes the whole width of a section, as high as the list is", async () => {
    const { hass } = repairsHass();
    const element = await show(hass);

    expect(element.getGridOptions()).toEqual({
      columns: 12,
      rows: "auto",
      min_columns: 6,
    });
  });

  it("refuses options it does not know", () => {
    const element = document.createElement(TAG) as CardElement;

    expect(() => element.setConfig({ type: TAG, issues: "hue" })).toThrow();
    expect(() => element.setConfig({ type: TAG, max_issues: 0 })).toThrow();
    expect(() => element.setConfig({ type: TAG, max_issues: 2.5 })).toThrow();
  });
});

describe("with issues", () => {
  it("lists the open ones, worst first, with Home Assistant's titles", async () => {
    const { hass } = repairsHass([
      issue({ issue_id: "warning", translation_key: "a_warning" }),
      issue({
        issue_id: "error",
        severity: "error",
        translation_key: "an_error",
      }),
      issue({
        domain: "hue",
        issue_id: "critical",
        severity: "critical",
        translation_key: "bridge_gone",
      }),
      issue({ issue_id: "ignored", ignored: true }),
    ]);

    const element = await show(hass);

    expect(titles(element)).toEqual([
      titleOf("bridge_gone", "hue"),
      titleOf("an_error"),
      titleOf("a_warning"),
    ]);
    expect(element.hidden).toBe(false);
  });

  it("loads the titles and names of every integration on it", async () => {
    const { hass } = repairsHass([
      issue(),
      issue({ domain: "hue", issue_id: "hue" }),
    ]);

    await show(hass);

    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("issues", [
      "hue",
      "spook",
    ]);
    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("title", [
      "hue",
      "spook",
    ]);
  });

  it("says how bad, since when, and who raised it", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-28T08:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass } = repairsHass([issue()]);

    const element = await show(hass);

    const meta = element.shadowRoot!.querySelector(".meta")!.textContent!;
    expect(meta).toContain("<component.spook.config_panel.severity.warning>");
    expect(meta).toContain(
      '<component.spook.config_panel.repairs_card.reported {"time":"3 days ago","integration":"<component.spook.title>"}>',
    );
  });

  it("shows only Spook's, when asked", async () => {
    const { hass } = repairsHass([
      issue(),
      issue({ domain: "hue", issue_id: "hue", translation_key: "hue" }),
    ]);

    const element = await show(hass, { issues: "spook" });

    expect(titles(element)).toEqual([
      titleOf("automation_unknown_entity_references"),
    ]);
  });

  it("shows at most as many as asked, and links to the rest", async () => {
    const { hass } = repairsHass(
      ["a", "b", "c", "d", "e"].map((key) =>
        issue({ issue_id: key, translation_key: key }),
      ),
    );

    const element = await show(hass, { max_issues: 2 });

    expect(titles(element)).toHaveLength(2);
    const more =
      element.shadowRoot!.querySelector<HTMLAnchorElement>("a.more")!;
    expect(more.getAttribute("href")).toBe("/config/repairs");
    expect(more.textContent).toContain('{"count":3}');
  });

  it("opens Repairs in Settings when an issue is selected", async () => {
    const { hass } = repairsHass([issue()]);
    const element = await show(hass);
    const actions: CustomEvent[] = [];
    window.addEventListener("hass-action", (event) =>
      actions.push(event as CustomEvent),
    );

    element.shadowRoot!.querySelector<HTMLAnchorElement>("a.issue")!.click();

    expect(actions[actions.length - 1]!.detail).toEqual({
      config: {
        tap_action: { action: "navigate", navigation_path: "/config/repairs" },
      },
      action: "tap",
    });
  });

  it("ignores one, and it goes", async () => {
    const { hass, callWS, changed } = repairsHass([issue()]);
    const element = await show(hass);

    element
      .shadowRoot!.querySelector<HTMLButtonElement>("button.ignore")!
      .click();
    changed();
    await settle(element);

    expect(callWS).toHaveBeenCalledWith({
      type: "repairs/ignore_issue",
      domain: "spook",
      issue_id: issue().issue_id,
      ignore: true,
    });
    expect(titles(element)).toEqual([]);
    expect(element.hidden).toBe(true);
  });

  it("says so when an Ignore does not go through", async () => {
    const { hass, callWS } = repairsHass([issue()]);
    const element = await show(hass);
    vi.spyOn(console, "error").mockImplementation(() => {});
    callWS.mockImplementationOnce(async () => {
      throw { code: "unknown_issue", message: "Gone" };
    });

    element
      .shadowRoot!.querySelector<HTMLButtonElement>("button.ignore")!
      .click();
    await settle(element);

    expect(
      element.shadowRoot!.querySelector(".problem")!.textContent,
    ).toContain("<component.spook.config_panel.repairs.failed>");
    vi.restoreAllMocks();
  });

  it("follows the issue registry, without asking again and again", async () => {
    const { hass, callWS, registry, changed } = repairsHass();
    const element = await show(hass);
    expect(element.hidden).toBe(true);

    registry.issues.push(issue());
    changed();
    await settle(element);

    expect(titles(element)).toHaveLength(1);
    expect(element.hidden).toBe(false);
    expect(
      callWS.mock.calls.filter(
        ([message]) => message.type === "repairs/list_issues",
      ),
    ).toHaveLength(2);
  });
});

describe("as a preview", () => {
  it("does nothing when pressed, not with a keyboard either", async () => {
    const { hass, callWS } = repairsHass([issue()]);
    const element = await show(hass, {}, { preview: true });
    const actions: Event[] = [];
    window.addEventListener("hass-action", (event) => actions.push(event));

    const card = element.shadowRoot!.querySelector("ha-card")!;
    expect(card.hasAttribute("inert")).toBe(true);

    element
      .shadowRoot!.querySelector<HTMLButtonElement>("button.ignore")!
      .click();
    element.shadowRoot!.querySelector<HTMLAnchorElement>("a.issue")!.click();
    await settle(element);

    expect(callWS).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "repairs/ignore_issue" }),
    );
    expect(actions).toHaveLength(0);
  });
});

describe("its strings", () => {
  it("asks again on the next update while loading them fails", async () => {
    const { hass } = repairsHass([issue()]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = hass.loadBackendTranslation as ReturnType<typeof vi.fn>;
    load.mockRejectedValue(new Error("offline"));

    const element = await show(hass);
    const asked = load.mock.calls.length;
    element.hass = { ...hass };
    await settle(element);

    expect(load.mock.calls.length).toBeGreaterThan(asked);
    vi.restoreAllMocks();
  });
});

describe("for somebody who is not an administrator", () => {
  it("lists the issues, with nothing to press", async () => {
    const { hass } = repairsHass(
      [issue({ issue_id: "a" }), issue({ issue_id: "b" })],
      { isAdmin: false },
    );

    const element = await show(hass, { max_issues: 1 });

    expect(titles(element)).toHaveLength(1);
    expect(element.shadowRoot!.querySelector("a")).toBeNull();
    expect(element.shadowRoot!.querySelector("button")).toBeNull();
    expect(element.shadowRoot!.querySelector(".more")!.textContent).toContain(
      '{"count":1}',
    );
  });
});

describe("with nothing wrong", () => {
  it("is not there at all, and keeps following", async () => {
    const { hass, isSubscribed } = repairsHass([issue({ ignored: true })]);
    const events: CustomEvent[] = [];
    document.addEventListener("card-visibility-changed", (event) =>
      events.push(event as CustomEvent),
    );

    const element = await show(hass);

    expect(element.hidden).toBe(true);
    expect(element.connectedWhileHidden).toBe(true);
    expect(events[events.length - 1]?.detail).toEqual({ value: false });
    expect(isSubscribed()).toBe(true);
  });

  it("stays with the ghost, when asked", async () => {
    const { hass } = repairsHass();

    const element = await show(hass, { show_empty: true });
    await vi.waitFor(() =>
      expect(element.shadowRoot!.querySelector(".ghost svg")).not.toBeNull(),
    );

    expect(element.hidden).toBe(false);
    expect(
      element
        .shadowRoot!.querySelector(".ghost svg")!
        .getAttribute("data-mood"),
    ).toBe("happy");
    expect(element.shadowRoot!.querySelector(".empty p")!.textContent).toBe(
      "<component.spook.config_panel.repairs_card.empty>",
    );
  });

  it("shows itself while the dashboard is edited, to be found", async () => {
    const { hass } = repairsHass();

    const element = await show(hass, {}, { preview: true });

    expect(element.hidden).toBe(false);
  });
});

describe("when the list cannot be read", () => {
  it("says so, rather than looking like all is well", async () => {
    const { hass, callWS } = repairsHass();
    callWS.mockRejectedValue({ code: "unknown_error", message: "Nope" });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const element = await show(hass);

    expect(element.hidden).toBe(false);
    expect(element.shadowRoot!.querySelector(".problem")).not.toBeNull();
    vi.restoreAllMocks();
  });
});
