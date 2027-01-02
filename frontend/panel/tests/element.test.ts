import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../src/main";
import { homeAssistant } from "./home-assistant";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  document.documentElement.classList.remove("dark");
  document.documentElement.style.backgroundColor = "";
  document.documentElement.removeAttribute("lang");
});

type PanelElement = HTMLElement & {
  hass: unknown;
  route?: { prefix?: string };
  panel?: { config?: { page?: string; forward?: string } };
};

const create = () => document.createElement("spook-panel") as PanelElement;

describe("<spook-panel>", () => {
  it("is defined, the way Home Assistant creates it by name", () => {
    expect(customElements.get("spook-panel")).toBeDefined();
  });

  it("shows the panel once it is on the page and has hass", async () => {
    const element = create();
    element.hass = homeAssistant().hass;
    document.body.append(element);
    await flushPromises();

    expect(element.querySelector("h1")?.textContent).toContain(
      "shell.greeting",
    );
  });

  it("follows Home Assistant into dark and back", async () => {
    const { hass } = homeAssistant();
    const element = create();
    element.hass = hass;
    document.body.append(element);
    await flushPromises();
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    element.hass = { ...hass, themes: { darkMode: true } };
    await flushPromises();
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    element.hass = { ...hass, themes: { darkMode: false } };
    await flushPromises();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("is dark in a dark theme that Home Assistant calls light", async () => {
    document.documentElement.style.backgroundColor = "rgb(17, 17, 17)";
    const { hass } = homeAssistant();
    const themes = { darkMode: false, theme: "mine", themes: { mine: {} } };
    const element = create();
    element.hass = { ...hass, themes };
    document.body.append(element);
    await flushPromises();
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    document.documentElement.style.backgroundColor = "rgb(250, 250, 250)";
    element.hass = { ...hass, themes: { ...themes } };
    await flushPromises();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("speaks the language Home Assistant shows", async () => {
    const { hass } = homeAssistant();
    const element = create();
    element.hass = { ...hass, language: "nl" };
    document.body.append(element);
    await flushPromises();
    expect(document.documentElement.lang).toBe("nl");

    element.hass = { ...hass, language: "pt-BR" };
    await flushPromises();
    expect(document.documentElement.lang).toBe("pt-BR");
  });

  it("runs in the direction of the language", async () => {
    const translationMetadata = {
      translations: { he: { isRTL: true }, nl: {} },
    };
    const { hass } = homeAssistant();
    const element = create();
    element.hass = { ...hass, language: "he", translationMetadata };
    document.body.append(element);
    await flushPromises();
    expect(document.documentElement.dir).toBe("rtl");

    element.hass = { ...hass, language: "nl", translationMetadata };
    await flushPromises();
    expect(document.documentElement.dir).toBe("ltr");
  });

  it("goes when it is taken off the page", async () => {
    const element = create();
    element.hass = homeAssistant().hass;
    document.body.append(element);
    await flushPromises();

    element.remove();

    expect(element.childElementCount).toBe(0);
  });
});

describe("<spook-panel>, leaving", () => {
  it("keeps its toasts inside, so Home Assistant emptying the page breaks nothing", async () => {
    const element = create();
    element.hass = homeAssistant().hass;
    document.body.append(element);
    await flushPromises();

    expect(
      element.querySelector(
        "[data-portal] [data-reka-toast-viewport], [data-portal] ol",
      ),
    ).not.toBeNull();
    expect(document.body.children).toHaveLength(1);

    // What Home Assistant does on pagehide: everything out of body at once.
    document.body.replaceChildren();
    expect(element.childElementCount).toBe(0);
  });
});

describe("<spook-panel>, as X-ray's address with its item off", () => {
  const forwardDoor = () => {
    const element = create();
    element.hass = homeAssistant().hass;
    element.route = { prefix: "/xray" };
    element.panel = { config: { page: "xray", forward: "/spook" } };
    return element;
  };

  it("sends an old link on to Spook's panel and shows nothing itself", async () => {
    const navigate = vi.fn();
    vi.spyOn(window, "parent", "get").mockReturnValue({
      location: {
        pathname: "/xray/area/kitchen",
        search: "?lens=problems",
        hash: "",
      },
      customPanel: { navigate },
    } as unknown as Window);

    const element = forwardDoor();
    document.body.append(element);
    await flushPromises();

    expect(navigate).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(
      "/spook/xray/area/kitchen?lens=problems",
      { replace: true },
    );
    expect(element.childElementCount).toBe(0);

    element.hass = homeAssistant().hass;
    await flushPromises();
    expect(navigate).toHaveBeenCalledOnce();
  });
});
