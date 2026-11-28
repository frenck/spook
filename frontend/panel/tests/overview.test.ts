import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { homeAssistant, issue, mountPanel } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the overview", () => {
  it("counts Spook's open issues by severity, and the ignored ones", async () => {
    const { hass } = homeAssistant([
      issue({ issue_id: "one" }),
      issue({ issue_id: "two" }),
      issue({ issue_id: "three", severity: "error" }),
      issue({
        issue_id: "four",
        ignored: true,
        dismissed_version: "2026.12.0",
      }),
      // Not Spook's: another integration's issue.
      issue({ issue_id: "five", domain: "hue", severity: "critical" }),
      // Not a finding: somebody made it with the repairs.create action.
      issue({ issue_id: "user_six", translation_key: "user_issue" }),
    ]);

    const { wrapper } = await mountPanel(hass);

    const count = (key: string) =>
      wrapper.find(`[data-count="${key}"]`).text().split("<")[0].trim();
    expect(count("critical")).toBe("0");
    expect(count("error")).toBe("1");
    expect(count("warning")).toBe("2");
    expect(count("ignored")).toBe("1");
  });

  it("looks spooked when something serious is open", async () => {
    const { hass } = homeAssistant([issue({ severity: "critical" })]);

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-state-title]").text()).toBe(
      "<component.spook.config_panel.overview.state.error.title>",
    );
    expect(wrapper.find("svg.spook-ghost").attributes("data-mood")).toBe(
      "spooked",
    );
  });

  it("looks happy with nothing open, ignored issues or not", async () => {
    const { hass } = homeAssistant([issue({ ignored: true })]);

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-state-title]").text()).toBe(
      "<component.spook.config_panel.overview.state.clear.title>",
    );
    expect(wrapper.find("svg.spook-ghost").attributes("data-mood")).toBe(
      "happy",
    );
  });

  it("shows which Spook is running", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-version]").text()).toBe(
      '<component.spook.config_panel.overview.version {"version":"4.0.0"}>',
    );
  });

  it("follows the issues while it is open", async () => {
    const { hass, state, fireIssueRegistryUpdated } = homeAssistant();
    const { wrapper } = await mountPanel(hass);

    state.issues.push(issue());
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(wrapper.find('[data-count="warning"]').text()).toContain("1");
  });

  it("says so when Spook is not loaded", async () => {
    const { hass, callWS } = homeAssistant();
    callWS.mockRejectedValue({ code: "not_loaded", message: "Not loaded" });

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.text()).toContain(
      "<component.spook.config_panel.problems.not_loaded>",
    );
    expect(wrapper.find("[data-count]").exists()).toBe(false);
  });

  it("loads the panel's strings and the titles of Spook's issues", async () => {
    const { hass } = homeAssistant();

    await mountPanel(hass);

    expect(hass.loadBackendTranslation).toHaveBeenCalledWith(
      "config_panel",
      "spook",
    );
    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("issues", "spook");
  });
});
