import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homeAssistant, issue, mountPanel } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const titles = (
  wrapper: { findAll: (selector: string) => { text(): string }[] },
  selector: string,
) => wrapper.findAll(`${selector} [data-title]`).map((title) => title.text());

describe("the repairs", () => {
  it("lists Spook's open issues, worst first, with their titles", async () => {
    const { hass } = homeAssistant([
      issue({ issue_id: "warning", translation_key: "a_warning" }),
      issue({
        issue_id: "error",
        severity: "error",
        translation_key: "an_error",
      }),
      issue({ issue_id: "hue", domain: "hue", translation_key: "not_ours" }),
      issue({ issue_id: "user_1", translation_key: "user_issue" }),
    ]);

    const { wrapper } = await mountPanel(hass, "/repairs");

    expect(titles(wrapper, "")).toEqual([
      '<component.spook.issues.an_error.title {"automation":"Lights"}>',
      '<component.spook.issues.a_warning.title {"automation":"Lights"}>',
    ]);
  });

  it("says how old an issue is", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-28T08:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass } = homeAssistant([issue()]);

    const { wrapper } = await mountPanel(hass, "/repairs");

    expect(wrapper.find("[data-issue] time").text()).toBe("3 days ago");
  });

  it("ignores an issue, and lists it as ignored", async () => {
    const { hass, callWS } = homeAssistant([issue()]);
    const { wrapper } = await mountPanel(hass, "/repairs");

    const ignore = wrapper
      .findAll("[data-issue] button")
      .find((button) => button.text().includes("repairs.ignore"));
    await ignore!.trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "repairs/ignore_issue",
      domain: "spook",
      issue_id: issue().issue_id,
      ignore: true,
    });
    expect(wrapper.find("[data-empty]").exists()).toBe(true);
    expect(wrapper.findAll("[data-ignored] [data-issue]")).toHaveLength(1);
  });

  it("takes an ignore back", async () => {
    const { hass, callWS } = homeAssistant([
      issue({ ignored: true, dismissed_version: "2026.12.0" }),
    ]);
    const { wrapper } = await mountPanel(hass, "/repairs");

    const undo = wrapper
      .findAll("[data-ignored] [data-issue] button")
      .find((button) => button.text().includes("repairs.undo"));
    await undo!.trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "repairs/ignore_issue",
      domain: "spook",
      issue_id: issue().issue_id,
      ignore: false,
    });
    expect(wrapper.find("[data-ignored]").exists()).toBe(false);
    expect(wrapper.findAll("[data-issue]")).toHaveLength(1);
  });

  it("sends fixing to Home Assistant's own Repairs", async () => {
    const navigate = vi.fn();
    const parent = { customPanel: { navigate } } as unknown as Window;
    vi.spyOn(window, "parent", "get").mockReturnValue(
      parent as Window & typeof globalThis,
    );
    const { hass } = homeAssistant([issue()]);
    const { wrapper } = await mountPanel(hass, "/repairs");

    const fix = wrapper.find('[data-issue] a[href^="/config/repairs"]');
    await fix.trigger("click");

    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      "/config/repairs?historyBack=1",
    );
    vi.restoreAllMocks();
  });

  it("shows the ghost when nothing is open", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass, "/repairs");

    expect(
      wrapper.find("[data-empty] svg.spook-ghost").attributes("data-mood"),
    ).toBe("happy");
  });

  it("stops following the issues when it goes", async () => {
    const { hass, fireIssueRegistryUpdated, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/repairs");
    const calls = callWS.mock.calls.length;

    wrapper.unmount();
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(callWS.mock.calls.length).toBe(calls);
  });
});
