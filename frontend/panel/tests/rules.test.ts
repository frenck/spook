import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  groupRules,
  groupSwitch,
  matchesSearch,
  passesFilter,
  type DescribedRule,
} from "../src/rules";
import { RETRY_AFTER } from "../src/composables/rules";
import { homeAssistant, mountPanel, rule } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const described = (overrides: Partial<DescribedRule> = {}): DescribedRule => ({
  ...rule(overrides),
  name: "Unknown entities in automations",
  description: "Finds automations that use an entity that no longer exists.",
  ...overrides,
});

describe("grouping the rules", () => {
  it("groups by domain, groups and rules sorted by name", () => {
    const groups = groupRules(
      [
        described({ rule_id: "b", domain: "script", name: "Zebra" }),
        described({ rule_id: "a", domain: "automation", name: "Yak" }),
        described({ rule_id: "c", domain: "automation", name: "Ant" }),
      ],
      (domain) => (domain === "script" ? "Scripts" : "Automations"),
      "en",
    );

    expect(
      groups.map((group) => [group.name, group.rules.map((item) => item.name)]),
    ).toEqual([
      ["Automations", ["Ant", "Yak"]],
      ["Scripts", ["Zebra"]],
    ]);
  });

  it("switches a group on while any of it is off, off once all are on", () => {
    const mixed = {
      domain: "automation",
      name: "Automations",
      rules: [
        described({ rule_id: "a" }),
        described({ rule_id: "b", enabled: false }),
      ],
    };
    const allOn = { ...mixed, rules: [described({ rule_id: "a" })] };

    expect(groupSwitch(mixed)).toEqual({ a: true, b: true });
    expect(groupSwitch(allOn)).toEqual({ a: false });
  });
});

describe("searching and filtering", () => {
  it("finds every word, in name or description, in any order", () => {
    const item = described();

    expect(matchesSearch(item, "")).toBe(true);
    expect(matchesSearch(item, "  AUTOMATIONS unknown ")).toBe(true);
    expect(matchesSearch(item, "exists unknown")).toBe(true);
    expect(matchesSearch(item, "unknown scripts")).toBe(false);
  });

  it("filters on, off, and with open issues", () => {
    const on = rule();
    const off = rule({ enabled: false });
    const open = rule({ open_issues: 2 });
    const ignoredOnly = rule({ ignored_issues: 3 });

    expect([on, off].map((item) => passesFilter(item, "all"))).toEqual([
      true,
      true,
    ]);
    expect([on, off].map((item) => passesFilter(item, "on"))).toEqual([
      true,
      false,
    ]);
    expect([on, off].map((item) => passesFilter(item, "off"))).toEqual([
      false,
      true,
    ]);
    expect(
      [open, ignoredOnly].map((item) => passesFilter(item, "open")),
    ).toEqual([true, false]);
  });
});

const RULES = [
  rule(),
  rule({
    rule_id: "automation_unknown_area_references",
    open_issues: 2,
    ignored_issues: 1,
  }),
  rule({
    rule_id: "script_unknown_entity_references",
    domain: "script",
    enabled: false,
    documentation_url: null,
  }),
];

const switchOf = (
  wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"],
  ruleId: string,
) => wrapper.find(`[data-rule="${ruleId}"] [role="switch"]`);

describe("the rules page", () => {
  it("shows every rule by its group, with its counts and its switch", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    expect(
      wrapper
        .findAll("[data-group]")
        .map((group) => group.attributes("data-group")),
    ).toEqual(["automation", "script"]);
    expect(wrapper.find('[data-group="automation"] [data-count]').text()).toBe(
      '<component.spook.config_panel.rules_page.group_count {"on":2,"total":2}>',
    );

    const area = wrapper.find(
      '[data-rule="automation_unknown_area_references"]',
    );
    expect(area.find("[data-name]").text()).toBe(
      "<component.spook.config_panel.rules.automation_unknown_area_references.name>",
    );
    expect(area.find("[data-open]").text()).toContain('{"count":2}');
    expect(area.find("[data-ignored]").text()).toContain('{"count":1}');
    expect(area.find("a").attributes("href")).toBe(
      "https://spook.boo/automation?utm_source=spook&utm_medium=referral&utm_campaign=spook_integration#unknown-entity-references",
    );

    const script = wrapper.find(
      '[data-rule="script_unknown_entity_references"]',
    );
    expect(script.find("a").exists()).toBe(false);
    expect(
      switchOf(wrapper, "script_unknown_entity_references").attributes(
        "aria-checked",
      ),
    ).toBe("false");
  });

  it("says what switching off does", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    expect(wrapper.find("[data-switching-off]").text()).toBe(
      "<component.spook.config_panel.rules_page.switching_off>",
    );
  });

  it("switches a rule, busy until Home Assistant answers", async () => {
    const { hass, callWS, holdUpdates } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");
    const release = holdUpdates();

    await switchOf(wrapper, "automation_unknown_entity_references").trigger(
      "click",
    );
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/rules/update",
      rules: { automation_unknown_entity_references: false },
    });
    // Not guessed: still on, and waiting.
    const waiting = switchOf(wrapper, "automation_unknown_entity_references");
    expect(waiting.attributes("aria-checked")).toBe("true");
    expect(waiting.attributes("disabled")).toBeDefined();

    release();
    await flushPromises();

    const done = switchOf(wrapper, "automation_unknown_entity_references");
    expect(done.attributes("aria-checked")).toBe("false");
    expect(done.attributes("disabled")).toBeUndefined();
  });

  it("says so when a switch is refused, and leaves the switch", async () => {
    const { hass, state } = homeAssistant([], RULES);
    state.refuseUpdate = { code: "unknown_rule", message: "Spook has no rule" };
    const { wrapper } = await mountPanel(hass, "/rules");

    await switchOf(wrapper, "automation_unknown_entity_references").trigger(
      "click",
    );
    await flushPromises();

    const after = switchOf(wrapper, "automation_unknown_entity_references");
    expect(after.attributes("aria-checked")).toBe("true");
    expect(after.attributes("disabled")).toBeUndefined();
    // The toast shows a moment later, in its own corner of the page.
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "<component.spook.config_panel.rules_page.refused>",
      ),
    );
  });

  it("switches a whole group off in one call", async () => {
    const { hass, callWS } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    const button = wrapper.find(
      '[data-group="automation"] [data-switch-group]',
    );
    expect(button.text()).toBe(
      "<component.spook.config_panel.rules_page.switch_all_off>",
    );
    await button.trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/rules/update",
      rules: {
        automation_unknown_area_references: false,
        automation_unknown_entity_references: false,
      },
    });
    expect(
      wrapper.find('[data-group="automation"] [data-switch-group]').text(),
    ).toBe("<component.spook.config_panel.rules_page.switch_all_on>");
  });

  it("keeps an event that is newer than the answer to a switch", async () => {
    const { hass, fireRules, holdUpdates } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");
    const release = holdUpdates();
    const area = '[data-rule="automation_unknown_area_references"]';

    await switchOf(wrapper, "automation_unknown_area_references").trigger(
      "click",
    );
    await flushPromises();
    // Switched off, its issues go, and Home Assistant says so before the
    // answer arrives. The answer still counts them.
    fireRules({
      rules: [
        rule({
          rule_id: "automation_unknown_area_references",
          enabled: false,
        }),
      ],
    });
    release();
    await flushPromises();

    expect(wrapper.find(`${area} [data-open]`).exists()).toBe(false);
    expect(
      switchOf(wrapper, "automation_unknown_area_references").attributes(
        "aria-checked",
      ),
    ).toBe("false");
  });

  it("follows a switch made elsewhere", async () => {
    const { hass, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    fireRules({ rules: [rule({ enabled: false, open_issues: 0 })] });
    await flushPromises();

    expect(
      switchOf(wrapper, "automation_unknown_entity_references").attributes(
        "aria-checked",
      ),
    ).toBe("false");
  });

  it("keeps every row where it is while the rules look", async () => {
    const { hass, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");
    const rows = () => wrapper.findAll("[data-rule]").map((row) => row.element);
    const before = rows();

    // How a look of every rule arrives: all of them starting in one event,
    // then each one done in an event of its own, in no particular order.
    fireRules({ rules: RULES.map((item) => ({ ...item, looking: true })) });
    await flushPromises();
    const looking = rows();
    for (const item of [...RULES].reverse()) {
      fireRules({
        rules: [
          {
            ...item,
            last_look: {
              finished: "2026-11-29T12:00:00+00:00",
              outcome: "fine",
              detail: null,
              left_out: 0,
            },
          },
        ],
      });
      await flushPromises();
    }

    // The same elements, in the same order: nothing was sorted again, and
    // no row was made anew.
    const sameRows = (after: Element[]) =>
      after.length === before.length &&
      after.every((row, index) => row === before[index]);
    expect(sameRows(looking)).toBe(true);
    expect(sameRows(rows())).toBe(true);
  });

  it("filters, and searches, and shows the ghost when nothing matches", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    const offTab = wrapper
      .findAll("[data-filter] button")
      .find((button) => button.text().includes("rules_page.filter.off"));
    await offTab!.trigger("mousedown", { button: 0 });
    await offTab!.trigger("click");
    await flushPromises();
    expect(
      wrapper.findAll("[data-rule]").map((row) => row.attributes("data-rule")),
    ).toEqual(["script_unknown_entity_references"]);

    await wrapper.find("input[data-search]").setValue("nothing like it");
    await flushPromises();
    expect(wrapper.findAll("[data-rule]")).toHaveLength(0);
    expect(wrapper.find("[data-empty]").exists()).toBe(true);
  });

  it("starts over after a reconnect, with only the rules there are", async () => {
    const { hass, state, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");
    const addEventListener = vi.mocked(hass.connection.addEventListener);
    const [, reconnected] = addEventListener.mock.calls.find(
      ([event]) => event === "ready",
    )!;

    // Home Assistant came back with a Spook that has one rule less.
    state.rules = state.rules.filter(
      (item) => item.rule_id !== "script_unknown_entity_references",
    );
    (reconnected as () => void)();
    await flushPromises();

    expect(
      wrapper.findAll("[data-rule]").map((row) => row.attributes("data-rule")),
    ).toEqual([
      "automation_unknown_area_references",
      "automation_unknown_entity_references",
    ]);

    // And the new subscription is the one the page follows.
    fireRules({ rules: [rule({ enabled: false })] });
    await flushPromises();
    expect(
      switchOf(wrapper, "automation_unknown_entity_references").attributes(
        "aria-checked",
      ),
    ).toBe("false");
  });

  it("waits for Home Assistant to start, and asks again", async () => {
    vi.useFakeTimers();
    const { hass, state } = homeAssistant([], RULES);
    state.refuseSubscribe = { code: "not_set_up", message: "Starting" };
    const { wrapper } = await mountPanel(hass, "/rules");

    expect(wrapper.find("[data-problem]").text()).toContain(
      "rules_page.problems.not_set_up",
    );

    state.refuseSubscribe = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(wrapper.find("[data-problem]").exists()).toBe(false);
    expect(wrapper.findAll("[data-rule]")).toHaveLength(3);
  });

  it("says when Spook went, and comes back with it", async () => {
    vi.useFakeTimers();
    const { hass, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    fireRules({ not_loaded: true });
    await flushPromises();
    expect(wrapper.find("[data-problem]").text()).toContain(
      "rules_page.problems.not_loaded",
    );
    expect(wrapper.findAll("[data-rule]")).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();
    expect(wrapper.findAll("[data-rule]")).toHaveLength(3);
  });
});

describe("the details of a check", () => {
  it("keeps the key behind a button that says it opens", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    const row = wrapper.find(
      '[data-rule="automation_unknown_area_references"]',
    );
    const toggle = row.find("[data-rule-details-toggle]");
    const details = row.find("[data-rule-details]");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.attributes("aria-controls")).toBe(details.attributes("id"));
    expect(details.isVisible()).toBe(false);

    await toggle.trigger("click");

    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(details.isVisible()).toBe(true);
    expect(row.find("[data-rule-key]").text()).toBe(
      "automation_unknown_area_references",
    );
  });

  it("copies the key", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    const row = wrapper.find(
      '[data-rule="automation_unknown_area_references"]',
    );
    await row.find("[data-copy-key]").trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledWith(
      "automation_unknown_area_references",
    );
    expect(row.find('[role="status"]').text()).toContain("rules_page.copied");
    vi.unstubAllGlobals();
  });
});

describe("the rules on Overview", () => {
  it("says how many rules are on, and links to them", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/");

    const line = wrapper.find("[data-rules-on]");
    expect(line.text()).toBe(
      '<component.spook.config_panel.rules_page.summary {"on":2,"total":3}>',
    );
    expect(line.attributes("href")).toBe("/repairs/checks");
  });
});

describe("one rule only", () => {
  it("shows the rule it was asked for, and nothing else", async () => {
    const { hass } = homeAssistant([], RULES);

    const { wrapper } = await mountPanel(
      hass,
      "/rules?rule=script_unknown_entity_references",
    );

    expect(
      wrapper.findAll("[data-rule]").map((row) => row.attributes("data-rule")),
    ).toEqual(["script_unknown_entity_references"]);
    expect(wrapper.find("[data-search]").exists()).toBe(false);
    expect(wrapper.find("[data-only-rule]").exists()).toBe(true);
  });

  it("leaves the group's switches to the full list", async () => {
    const { hass } = homeAssistant([], RULES);

    // The other automation rule shares its group, and does not show.
    const { wrapper } = await mountPanel(
      hass,
      "/rules?rule=automation_unknown_area_references",
    );

    expect(wrapper.findAll("[data-rule]")).toHaveLength(1);
    expect(wrapper.find("[data-switch-group]").exists()).toBe(false);
    expect(wrapper.find("[data-inspect-group]").exists()).toBe(false);
    expect(wrapper.find("[data-count]").exists()).toBe(false);
    expect(
      switchOf(wrapper, "automation_unknown_area_references").exists(),
    ).toBe(true);
  });

  it("leads back to every rule", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper, router } = await mountPanel(
      hass,
      "/rules?rule=script_unknown_entity_references",
    );

    await wrapper.find("[data-only-rule-clear]").trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe("/repairs/checks");
    expect(wrapper.findAll("[data-rule]")).toHaveLength(3);
  });
});
