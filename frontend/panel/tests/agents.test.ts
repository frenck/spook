import { readFileSync } from "node:fs";
import { join } from "node:path";
import { icons } from "@iconify-json/mdi";
import {
  flushPromises,
  type DOMWrapper,
  type VueWrapper,
} from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupTools, matchesSearch } from "../src/agent-tools";
import { RETRY_AFTER } from "../src/composables/rules";
import {
  AGENT_TOOLS,
  agentTool,
  homeAssistant,
  mountPanel,
} from "./home-assistant";

// The English the page shows, so what a person reads is what is tested.
const strings = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "../../../custom_components/spook/translations/en.json",
    ),
    "utf8",
  ),
).config_panel;

const PREFIX = "component.spook.config_panel.";

/**
 * Home Assistant's `localize` with Spook's English: the string with its
 * placeholders filled in, and empty for a key it does not have.
 */
const english = (key: string, values?: Record<string, unknown>): string => {
  if (!key.startsWith(PREFIX)) {
    return `<${key}>`;
  }
  const found = key
    .slice(PREFIX.length)
    .split(".")
    .reduce<unknown>(
      (at, part) =>
        at && typeof at === "object"
          ? (at as Record<string, unknown>)[part]
          : undefined,
      strings,
    );
  return typeof found === "string"
    ? found.replace(/\{(\w+)\}/g, (_, name: string) =>
        String(values?.[name] ?? `{${name}}`),
      )
    : "";
};

const inEnglish = () => {
  const home = homeAssistant();
  home.hass.localize = vi.fn(english);
  return home;
};

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const summary = (wrapper: VueWrapper) =>
  wrapper.find("[data-summary] h2").text();

const group = (wrapper: VueWrapper, key: string) =>
  wrapper.find(`[data-agent-group="${key}"]`);

const row = (wrapper: VueWrapper, name: string) =>
  wrapper.find(`[data-agent-tool="${name}"]`);

const switchOf = (wrapper: VueWrapper, name: string) =>
  row(wrapper, name).find('[role="switch"]');

const open = async (wrapper: VueWrapper, key: string) => {
  await group(wrapper, key).find("[data-toggle]").trigger("click");
};

/**
 * Which icon an icon of the page is: `spook:<name>` for one of Spook's own
 * set, which says so, `mdi:<name>` for the Material Design Icon it draws.
 */
const iconOf = (icon: DOMWrapper<Element>): string => {
  const spook = icon.attributes("data-spook-icon");
  if (spook) {
    return `spook:${spook}`;
  }

  const drawn = icon.find("path").attributes("d");
  const name = Object.keys(icons.icons).find((key) =>
    icons.icons[key].body.includes(`d="${drawn}"`),
  );
  return `mdi:${name}`;
};

const updates = (callWS: ReturnType<typeof homeAssistant>["callWS"]) =>
  callWS.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === "spook/agent_tools/update");

describe("the AI agents page", () => {
  it("sits under Settings, next to Spook's own settings", async () => {
    const { hass } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    expect(wrapper.find("[role=tab][aria-selected=true]").text()).toContain(
      "Settings",
    );
    const nav = wrapper.find('nav[aria-label="Settings"]');
    expect(nav.text()).toContain("AI agents");
    expect(wrapper.text()).toContain(
      "Choose what AI agents may do in your home through me.",
    );
  });

  it("counts what an agent is handed", async () => {
    const { hass, state } = inEnglish();
    state.agentTools.groups_off = ["energy"];
    state.agentTools.tools = state.agentTools.tools.map((tool) => ({
      ...tool,
      handed_out: tool.group !== "energy",
    }));
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    expect(summary(wrapper)).toBe("4 of 7 things AI agents can do are on");
    expect(group(wrapper, "energy").find("[data-count]").text()).toBe(
      "0 of 3 on",
    );
    expect(
      group(wrapper, "repairs_and_ideas").find("[data-count]").text(),
    ).toBe("3 of 3 on");
  });

  it("shows only the groups this home has, in order, all closed", async () => {
    const { hass } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    const groups = wrapper.findAll("[data-agent-group]");
    expect(groups.map((item) => item.attributes("data-agent-group"))).toEqual([
      "repairs_and_ideas",
      "xray",
      "energy",
    ]);
    expect(groups.map((item) => item.find("[data-name]").text())).toEqual([
      "Repairs and ideas",
      "X-ray",
      "Energy",
    ]);
    expect(wrapper.find("[data-agent-tool]").exists()).toBe(false);
    expect(
      groups.map((item) =>
        item.find("[data-toggle]").attributes("aria-expanded"),
      ),
    ).toEqual(["false", "false", "false"]);
  });

  it("opens a group: a row each, harmless first, with a badge", async () => {
    const { hass } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    await open(wrapper, "energy");

    expect(
      group(wrapper, "energy")
        .find("[data-toggle]")
        .attributes("aria-expanded"),
    ).toBe("true");
    const rows = group(wrapper, "energy").findAll("[data-agent-tool]");
    expect(rows.map((item) => item.find("[data-title]").text())).toEqual([
      "Report energy use over a period",
      "Put a sensor on the energy dashboard",
      "Take a device off the energy dashboard",
    ]);
    expect(rows.map((item) => item.find("[data-kind]").text())).toEqual([
      "Only looks",
      "Can change things",
      "Can overwrite or remove things",
    ]);

    await open(wrapper, "energy");
    expect(group(wrapper, "energy").find("[data-agent-tool]").exists()).toBe(
      false,
    );
  });

  it("gives every group and every row an icon, for the eye only", async () => {
    const { hass } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");
    await open(wrapper, "energy");

    const groupIcons = wrapper.findAll("[data-group-icon]");
    expect(groupIcons.map(iconOf)).toEqual([
      "spook:ghost",
      "spook:xray",
      "mdi:lightning-bolt",
    ]);
    const rowIcons = group(wrapper, "energy").findAll("[data-tool-icon]");
    expect(rowIcons.map(iconOf)).toEqual([
      "mdi:chart-bar",
      "spook:card-energy-distribution",
      "spook:smart-plug",
    ]);

    // Nothing to read out, and nothing to stop at with the keyboard: the
    // name of the group and the title of the tool say it all.
    for (const icon of [...groupIcons, ...rowIcons]) {
      expect(icon.attributes("aria-hidden")).toBe("true");
      expect(icon.attributes("tabindex")).toBeUndefined();
    }
    expect(switchOf(wrapper, "energy_report").attributes("aria-label")).toBe(
      "Report energy use over a period",
    );
  });

  it("draws the icon for anything where it has no icon of its own", async () => {
    const { hass, state } = inEnglish();
    state.agentTools.tools.push(
      agentTool({
        name: "spook__xray_path",
        group: "xray",
        icon: "mdi:no-such-icon",
      }),
      agentTool({
        name: "spook__xray_impact",
        group: "xray",
        icon: "spook:no-such-icon",
      }),
      agentTool({ name: "spook__xray_between", group: "xray", icon: "" }),
      agentTool({ name: "spook__brand_new_thing", group: "kitchen" }),
    );
    const { wrapper } = await mountPanel(hass, "/settings/agents");
    await open(wrapper, "xray");

    for (const name of ["xray_path", "xray_impact", "xray_between"]) {
      expect(iconOf(row(wrapper, name).find("[data-tool-icon]"))).toBe(
        "mdi:star-four-points-outline",
      );
    }
    expect(iconOf(row(wrapper, "xray_overview").find("[data-tool-icon]"))).toBe(
      "spook:xray",
    );
    expect(iconOf(group(wrapper, "kitchen").find("[data-group-icon]"))).toBe(
      "mdi:dots-horizontal-circle-outline",
    );
  });

  it("switches a whole group, and the rows keep their own switches", async () => {
    const { hass, callWS } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");
    await open(wrapper, "energy");

    await group(wrapper, "energy").find("[data-switch-group]").trigger("click");
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/agent_tools/update", groups: { energy: false } },
    ]);
    expect(summary(wrapper)).toBe("4 of 7 things AI agents can do are on");
    expect(
      group(wrapper, "energy")
        .find("[data-switch-group]")
        .attributes("aria-checked"),
    ).toBe("false");
    for (const name of [
      "energy_report",
      "add_to_energy",
      "remove_energy_device",
    ]) {
      expect(row(wrapper, name).attributes("data-held")).toBe("true");
      expect(switchOf(wrapper, name).attributes("aria-checked")).toBe("true");
    }

    // Back on, every row is as it was.
    await group(wrapper, "energy").find("[data-switch-group]").trigger("click");
    await flushPromises();

    expect(summary(wrapper)).toBe("7 of 7 things AI agents can do are on");
    expect(row(wrapper, "energy_report").attributes("data-held")).toBe(
      undefined,
    );
  });

  it("switches a tool inside a group that is off, which stays held", async () => {
    const { hass, callWS, state } = inEnglish();
    state.agentTools.groups_off = ["energy"];
    state.agentTools.tools = state.agentTools.tools.map((tool) => ({
      ...tool,
      handed_out: tool.group !== "energy",
    }));
    const { wrapper } = await mountPanel(hass, "/settings/agents");
    await open(wrapper, "energy");

    await switchOf(wrapper, "add_to_energy").trigger("click");
    await flushPromises();

    expect(updates(callWS)).toEqual([
      {
        type: "spook/agent_tools/update",
        tools: { spook__add_to_energy: false },
      },
    ]);
    expect(switchOf(wrapper, "add_to_energy").attributes("aria-checked")).toBe(
      "false",
    );
    expect(row(wrapper, "add_to_energy").attributes("data-held")).toBe("true");
    expect(summary(wrapper)).toBe("4 of 7 things AI agents can do are on");

    // The group back on: that one tool stays off.
    await group(wrapper, "energy").find("[data-switch-group]").trigger("click");
    await flushPromises();

    expect(summary(wrapper)).toBe("6 of 7 things AI agents can do are on");
    expect(group(wrapper, "energy").find("[data-count]").text()).toBe(
      "2 of 3 on",
    );
  });

  it("lets agents only look: what changes dims and counts as off", async () => {
    const { hass, callWS } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");
    await open(wrapper, "energy");

    await wrapper.find("[data-look-only]").trigger("click");
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/agent_tools/update", look_only: true },
    ]);
    expect(wrapper.find("[data-look-only]").attributes("aria-checked")).toBe(
      "true",
    );
    expect(summary(wrapper)).toBe("3 of 7 things AI agents can do are on");
    expect(row(wrapper, "energy_report").attributes("data-held")).toBe(
      undefined,
    );
    for (const name of ["add_to_energy", "remove_energy_device"]) {
      expect(row(wrapper, name).attributes("data-held")).toBe("true");
      expect(switchOf(wrapper, name).attributes("aria-checked")).toBe("true");
    }
  });

  it("stops asking agents to say Spook helped", async () => {
    const { hass, callWS, state } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    expect(wrapper.find("[data-ask-credit]").attributes("aria-checked")).toBe(
      "true",
    );
    expect(wrapper.text()).toContain("Ask AI agents to say when I helped");

    await wrapper.find("[data-ask-credit]").trigger("click");
    await flushPromises();

    expect(updates(callWS)).toEqual([
      { type: "spook/agent_tools/update", ask_credit: false },
    ]);
    expect(state.agentTools.ask_credit).toBe(false);
    expect(wrapper.find("[data-ask-credit]").attributes("aria-checked")).toBe(
      "false",
    );
    // What agents get stays as it was: it is no switch of what they may do.
    expect(summary(wrapper)).toBe("7 of 7 things AI agents can do are on");
  });

  it("puts a switch back, and says so, when Spook refuses", async () => {
    const { hass, state } = inEnglish();
    state.refuseAgentToolsUpdate = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(hass, "/settings/agents");
    await open(wrapper, "energy");

    await switchOf(wrapper, "energy_report").trigger("click");
    await flushPromises();

    expect(switchOf(wrapper, "energy_report").attributes("aria-checked")).toBe(
      "true",
    );
    expect(document.body.textContent).toContain(
      "I could not confirm that switch. The switches show how things are now.",
    );
    expect(document.body.textContent).toContain("Nope");
  });

  it("searches the titles, and opens the groups with a match", async () => {
    const { hass } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    await wrapper.find("input[data-search]").setValue("dashboard ENERGY");

    expect(
      wrapper
        .findAll("[data-agent-group]")
        .map((item) => item.attributes("data-agent-group")),
    ).toEqual(["energy"]);
    expect(
      group(wrapper, "energy")
        .find("[data-toggle]")
        .attributes("aria-expanded"),
    ).toBe("true");
    expect(
      wrapper
        .findAll("[data-agent-tool]")
        .map((item) => item.find("[data-title]").text()),
    ).toEqual([
      "Put a sensor on the energy dashboard",
      "Take a device off the energy dashboard",
    ]);

    // The name of a group finds all of it.
    await wrapper.find("input[data-search]").setValue("x-ray");
    expect(
      wrapper
        .findAll("[data-agent-tool]")
        .map((item) => item.attributes("data-agent-tool")),
    ).toEqual(["xray_overview"]);

    await wrapper.find("input[data-search]").setValue("aquarium");
    expect(wrapper.find("[data-empty]").text()).toBe(
      "Nothing matches that search.",
    );

    // Cleared, the page is calm again.
    await wrapper.find("input[data-search]").setValue("");
    expect(wrapper.find("[data-agent-tool]").exists()).toBe(false);
  });

  it("never shows the name of a tool, not even one without a title", async () => {
    const { hass, state } = inEnglish();
    state.agentTools.tools.push(
      agentTool({ name: "spook__brand_new_thing", group: "energy" }),
    );
    const { wrapper } = await mountPanel(hass, "/settings/agents");
    for (const key of ["repairs_and_ideas", "xray", "energy"]) {
      await open(wrapper, key);
    }

    expect(row(wrapper, "brand_new_thing").find("[data-title]").text()).toBe(
      "Something else AI agents can do",
    );
    expect(
      row(wrapper, "brand_new_thing")
        .find('[role="switch"]')
        .attributes("aria-label"),
    ).toBe("Something else AI agents can do");
    expect(wrapper.findAll("[data-agent-tool]")).toHaveLength(8);
    expect(wrapper.html()).not.toContain("spook__");
    expect(document.body.innerHTML).not.toContain("spook__");
  });

  it("says calmly when Home Assistant is too old for the tools", async () => {
    const { hass, state } = inEnglish();
    state.refuseAgentTools = {
      code: "not_supported",
      message:
        "This Home Assistant is too old for Spook's tools for AI agents.",
    };
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    expect(wrapper.find("[data-problem]").text()).toBe(
      strings.agents_page.problems.not_supported,
    );
    expect(wrapper.find("[data-summary]").exists()).toBe(false);
    expect(wrapper.find("[data-agent-group]").exists()).toBe(false);
    expect(wrapper.find("[data-instructions]").exists()).toBe(false);
  });

  it("asks again while Spook is not loaded", async () => {
    vi.useFakeTimers();
    const { hass, state } = inEnglish();
    state.refuseAgentTools = { code: "not_loaded", message: "Not loaded" };
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    expect(wrapper.find("[data-problem]").text()).toBe(
      strings.agents_page.problems.not_loaded,
    );

    state.refuseAgentTools = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(wrapper.find("[data-problem]").exists()).toBe(false);
    expect(summary(wrapper)).toBe("7 of 7 things AI agents can do are on");
  });
});

describe("what the people of this home tell agents", () => {
  const field = (wrapper: VueWrapper) =>
    wrapper.find("[data-instructions] textarea");

  // Typing alone, without the field letting go: `setValue` does both.
  const type = async (wrapper: VueWrapper, text: string) => {
    (field(wrapper).element as HTMLTextAreaElement).value = text;
    await field(wrapper).trigger("input");
  };

  it("shows what is saved, with the example as placeholder", async () => {
    const { hass, state } = inEnglish();
    state.agentTools.instructions = "The cat is called Boo.";
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    expect(wrapper.find("[data-instructions]").text()).toContain(
      "Tell AI agents something about this house",
    );
    expect((field(wrapper).element as HTMLTextAreaElement).value).toBe(
      "The cat is called Boo.",
    );
    expect(field(wrapper).attributes("placeholder")).toBe(
      strings.agents_page.instructions.placeholder,
    );
    expect(wrapper.find("[data-length]").exists()).toBe(false);
  });

  it("saves once the field lets go, never while typing", async () => {
    const { hass, callWS, state } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    await type(wrapper, "  Never touch the aquarium heater.  ");
    expect(updates(callWS)).toEqual([]);

    await field(wrapper).trigger("change");
    await flushPromises();

    expect(updates(callWS)).toEqual([
      {
        type: "spook/agent_tools/update",
        instructions: "  Never touch the aquarium heater.  ",
      },
    ]);
    expect(state.agentTools.instructions).toBe(
      "Never touch the aquarium heater.",
    );
    expect((field(wrapper).element as HTMLTextAreaElement).value).toBe(
      "Never touch the aquarium heater.",
    );

    // Nothing changed: nothing to save.
    await field(wrapper).trigger("change");
    await flushPromises();
    expect(updates(callWS)).toHaveLength(1);
  });

  it("saves the text of before again, typed back while a save is on its way", async () => {
    const { hass, callWS, state } = inEnglish();
    state.agentTools.instructions = "The cat is called Boo.";
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    // The first save has not answered yet when the old text is back:
    // Home Assistant takes its time over it.
    let answer = () => {};
    const waited = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const ask = hass.callWS;
    hass.callWS = (async (message: { type: string }) => {
      if (message.type === "spook/agent_tools/update") {
        await waited;
      }
      return ask(message);
    }) as typeof hass.callWS;

    await type(wrapper, "The dog is called Boo.");
    await field(wrapper).trigger("change");
    await type(wrapper, "The cat is called Boo.");
    await field(wrapper).trigger("change");
    answer();
    await flushPromises();

    expect(updates(callWS).map((update) => update.instructions)).toEqual([
      "The dog is called Boo.",
      "The cat is called Boo.",
    ]);
    expect(state.agentTools.instructions).toBe("The cat is called Boo.");
  });

  it("saves the fixed text, let go while the refusal was on its way", async () => {
    const { hass, callWS, state } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    let answer = () => {};
    const waited = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const ask = hass.callWS;
    hass.callWS = (async (message: { type: string; instructions?: string }) => {
      if (message.type !== "spook/agent_tools/update") {
        return ask(message);
      }
      await waited;
      if (message.instructions === "Too much.") {
        throw { code: "invalid_format", message: "That is too much" };
      }
      return ask(message);
    }) as typeof hass.callWS;

    await type(wrapper, "Too much.");
    await field(wrapper).trigger("change");
    await type(wrapper, "Just enough.");
    await field(wrapper).trigger("change");
    answer();
    await flushPromises();

    expect(state.agentTools.instructions).toBe("Just enough.");
    expect(wrapper.find("[data-instructions]").text()).not.toContain(
      "That is too much",
    );
    expect(updates(callWS)).toHaveLength(1);
  });

  it("keeps what is being typed when Spook is gone after a reconnect", async () => {
    const { hass, state } = inEnglish();
    const connection = new EventTarget();
    hass.connection = Object.assign(hass.connection, {
      addEventListener: connection.addEventListener.bind(connection),
      removeEventListener: connection.removeEventListener.bind(connection),
    });
    const { wrapper } = await mountPanel(hass, "/settings/agents");
    await type(wrapper, "Never touch the aquarium heater.");

    state.refuseAgentTools = { code: "not_loaded", message: "Not loaded" };
    connection.dispatchEvent(new Event("ready"));
    await flushPromises();

    expect(wrapper.find("[data-problem]").text()).toBe(
      strings.agents_page.problems.not_loaded,
    );
    expect((field(wrapper).element as HTMLTextAreaElement).value).toBe(
      "Never touch the aquarium heater.",
    );
  });

  it("counts only near the limit, and shows why Spook refuses", async () => {
    const { hass } = inEnglish();
    const { wrapper } = await mountPanel(hass, "/settings/agents");

    await type(wrapper, "x".repeat(1700));
    expect(wrapper.find("[data-length]").exists()).toBe(false);

    await type(wrapper, "👻".repeat(2001));
    expect(wrapper.find("[data-length]").text()).toBe(
      "2001 of 2000 characters",
    );

    await field(wrapper).trigger("change");
    await flushPromises();

    expect(wrapper.find("[data-refusal]").text()).toBe(
      "Instructions are 2000 characters at most",
    );
    // What was typed stays, to fix.
    expect((field(wrapper).element as HTMLTextAreaElement).value).toBe(
      "👻".repeat(2001),
    );
  });
});

describe("the tools without the page", () => {
  const titles: Record<string, string> = {
    spook__a: "Zebra",
    spook__b: "Ant",
    spook__c: "Yak",
  };
  const answer = {
    tools: [
      agentTool({ name: "spook__a", group: "energy" }),
      agentTool({ name: "spook__b", group: "energy", kind: "removes" }),
      agentTool({ name: "spook__c", group: "repairs_and_ideas" }),
      agentTool({ name: "spook__d", group: "from_a_later_spook" }),
    ],
    groups_off: [],
    look_only: false,
    instructions: "",
    ask_credit: true,
  };

  it("orders the groups like a person reads them, a new one last", () => {
    const groups = groupTools(
      answer,
      (name) => titles[name] ?? "",
      (key) => key,
      "en",
    );

    expect(groups.map((item) => item.key)).toEqual([
      "repairs_and_ideas",
      "energy",
      "from_a_later_spook",
    ]);
    // Only looks before can remove, whatever the alphabet says.
    expect(groups[1].tools.map((tool) => tool.title)).toEqual(["Zebra", "Ant"]);
  });

  it("finds every word, in the title or the group's name", () => {
    const [energy] = groupTools(
      { ...answer, tools: [answer.tools[0]] },
      () => "Report energy use over a period",
      () => "Energy",
      "en",
    );
    const [tool] = energy.tools;

    expect(matchesSearch(tool, energy, "")).toBe(true);
    expect(matchesSearch(tool, energy, " PERIOD report ")).toBe(true);
    expect(matchesSearch(tool, energy, "energy period")).toBe(true);
    expect(matchesSearch(tool, energy, "period aquarium")).toBe(false);
  });

  it("has a title for every tool the fake home has", () => {
    for (const tool of AGENT_TOOLS) {
      expect(
        strings.agents_page.tools[tool.name.replace(/^spook__/, "")],
      ).toBeTruthy();
    }
  });
});
