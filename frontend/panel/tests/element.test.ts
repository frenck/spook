import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import "../src/main";
import { homeAssistant } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  document.documentElement.classList.remove("dark");
  document.documentElement.removeAttribute("lang");
});

type PanelElement = HTMLElement & { hass: unknown };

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
