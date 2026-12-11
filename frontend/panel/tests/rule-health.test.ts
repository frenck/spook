import type {
  SpookLastLook,
  SpookRule,
} from "@spook/shared/websocket/rules-list";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ASKED_FOR } from "../src/composables/rules";
import {
  followRound,
  healthOf,
  needsAttention,
  newestLook,
  notLookedYet,
  waitsForFirstLook,
  type LookRound,
} from "../src/rule-health";
import { passesFilter } from "../src/rules";
import { happiness, homeAssistant, mountPanel, rule } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

// Every panel goes after its test, and the clock that ticks for it with it:
// a test that sets the time starts from that time, not from one an earlier
// test left running. Registered after the cleanup above so it runs before
// it, hooks run last first: a panel unmounts from the page, not from an
// empty one.
enableAutoUnmount(afterEach);

const look = (
  outcome: string,
  finished = "2026-11-29T10:00:00+00:00",
  detail: string | null = null,
): SpookLastLook =>
  // An outcome of a newer Spook is no `SpookLookOutcome` yet.
  ({ finished, outcome, detail }) as SpookLastLook;

const ids = (set: ReadonlySet<string> | undefined) => [...(set ?? [])].sort();

describe("how a rule is doing", () => {
  it("says how its last look went", () => {
    expect(healthOf(rule({ last_look: look("fine") }))).toBe("fine");
    expect(healthOf(rule({ last_look: look("could_not_look") }))).toBe(
      "could_not_look",
    );
    expect(healthOf(rule({ last_look: look("failed") }))).toBe("failed");
    expect(healthOf(rule({ last_look: look("nothing_to_look_at") }))).toBe(
      "nothing_to_look_at",
    );
    expect(healthOf(rule())).toBe("not_looked_yet");
  });

  it("calls an outcome it does not know a look, not an error", () => {
    const newer = rule({ last_look: look("nothing_there") });

    expect(healthOf(newer)).toBe("looked");
    expect(needsAttention(newer)).toBe(false);
  });

  it("looks while it looks, or once asked, over how it looked before", () => {
    const failed = rule({ last_look: look("failed") });

    expect(healthOf({ ...failed, looking: true })).toBe("looking");
    expect(healthOf(failed, true)).toBe("looking");
  });

  it("does not look when it does not run", () => {
    expect(healthOf(rule({ state: "switched_off" }), true)).toBe(
      "switched_off",
    );
    expect(healthOf(rule({ state: "failed_to_set_up" }))).toBe(
      "failed_to_set_up",
    );
  });

  it("needs attention when it could not look, failed, or did not set up", () => {
    const attention = [
      rule({ last_look: look("could_not_look") }),
      rule({ last_look: look("failed"), looking: true }),
      rule({ state: "failed_to_set_up" }),
    ];
    const fine = [
      rule(),
      rule({ last_look: look("fine") }),
      rule({ last_look: look("nothing_to_look_at") }),
      rule({ state: "switched_off", enabled: false }),
    ];

    expect(attention.map(needsAttention)).toEqual([true, true, true]);
    expect(fine.map(needsAttention)).toEqual([false, false, false, false]);
    expect(attention.map((item) => passesFilter(item, "attention"))).toEqual([
      true,
      true,
      true,
    ]);
  });
});

describe("the last look of all rules", () => {
  it("is the newest, whatever its outcome, in any time zone", () => {
    expect(
      newestLook([
        rule({ last_look: look("fine", "2026-11-29T10:00:00+00:00") }),
        rule({ last_look: look("failed", "2026-11-29T11:10:00+01:00") }),
        rule({ last_look: look("fine", "2026-11-29T10:15:00+00:00") }),
        rule(),
      ]),
    ).toBe("2026-11-29T10:15:00+00:00");
    expect(newestLook([rule()])).toBeUndefined();
  });

  it("knows a rule that waits for its first look", () => {
    expect(waitsForFirstLook(rule())).toBe(true);
    expect(waitsForFirstLook(rule({ looking: true }))).toBe(false);
    expect(waitsForFirstLook(rule({ last_look: look("fine") }))).toBe(false);
    expect(waitsForFirstLook(rule({ state: "switched_off" }))).toBe(false);
  });

  it("counts the rules that run and have not looked yet", () => {
    expect(
      notLookedYet([
        rule(),
        rule({ last_look: look("fine") }),
        rule({ state: "switched_off" }),
        rule({ state: "failed_to_set_up" }),
      ]),
    ).toBe(1);
  });
});

describe("a look of many rules", () => {
  const rules = ["a", "b", "c"].map((rule_id) => rule({ rule_id }));
  const looking = (...which: string[]) =>
    rules.map((item) => ({ ...item, looking: which.includes(item.rule_id) }));
  const none = new Set<string>();

  it("is no round for one rule looking on its own", () => {
    expect(followRound(undefined, looking("a"), none)).toBeUndefined();
  });

  it("starts when several look, and counts them done one by one", () => {
    let round: LookRound | undefined = followRound(
      undefined,
      looking("a", "b", "c"),
      none,
    );
    expect([round?.done.size, round?.rules.size]).toEqual([0, 3]);

    round = followRound(round, looking("b", "c"), none);
    expect(ids(round?.done)).toEqual(["a"]);

    // One that looks once more stays done: the count never goes back.
    round = followRound(round, looking("a", "c"), none);
    expect(ids(round?.done)).toEqual(["a", "b"]);

    expect(followRound(round, looking(), none)).toBeUndefined();
  });

  it("counts what was asked from the start, done only once it looked", () => {
    const asked = new Set(["a", "b", "c"]);

    // Asked, and nothing started yet: all three count from the press on.
    let round = followRound(undefined, looking(), asked);
    expect([round?.done.size, round?.rules.size]).toEqual([0, 3]);

    // One was done in one go, before the subscription said it looked.
    round = followRound(round, looking(), new Set(["b", "c"]));
    expect(ids(round?.done)).toEqual(["a"]);

    round = followRound(round, looking("b"), new Set(["c"]));
    expect([round?.done.size, round?.rules.size]).toEqual([1, 3]);
  });

  it("ignores rules that do not run", () => {
    const off = rules.map((item) => ({
      ...item,
      looking: true,
      state: "switched_off" as const,
    }));

    expect(followRound(undefined, off, none)).toBeUndefined();
  });
});

const RULES: SpookRule[] = [
  rule({
    rule_id: "automation_unknown_entity_references",
    last_look: look("fine", "2026-11-29T09:55:00+00:00"),
  }),
  rule({
    rule_id: "recorder_orphaned_statistics",
    domain: "recorder",
    last_look: look(
      "could_not_look",
      "2026-11-29T09:50:00+00:00",
      "the recorder is not there",
    ),
  }),
  rule({
    rule_id: "lovelace_unknown_entity_references",
    domain: "lovelace",
    last_look: look("failed", "2026-11-29T09:40:00+00:00", "KeyError"),
  }),
  rule({
    rule_id: "script_unknown_entity_references",
    domain: "script",
    last_look: look("nothing_there", "2026-11-29T09:30:00+00:00"),
  }),
  rule({ rule_id: "group_unknown_members", domain: "group" }),
];

const NOW = new Date("2026-11-29T10:00:00+00:00");

describe("rule health on the rules page", () => {
  it("says per rule how it last looked, and why it could not", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");
    const healthOfRow = (ruleId: string) =>
      wrapper.find(`[data-rule="${ruleId}"] [data-health]`);
    const detailOf = (ruleId: string) =>
      wrapper.find(`[data-rule="${ruleId}"] [data-detail]`);

    expect(
      healthOfRow("automation_unknown_entity_references").attributes(
        "data-health",
      ),
    ).toBe("fine");
    expect(
      healthOfRow("automation_unknown_entity_references").text(),
    ).toContain("5 minutes ago");
    expect(detailOf("automation_unknown_entity_references").exists()).toBe(
      false,
    );

    expect(detailOf("recorder_orphaned_statistics").text()).toBe(
      "the recorder is not there",
    );
    expect(detailOf("lovelace_unknown_entity_references").text()).toBe(
      "KeyError",
    );

    // A newer Spook's outcome is a quiet "looked", never an error.
    const newer = healthOfRow("script_unknown_entity_references");
    expect(newer.attributes("data-health")).toBe("looked");
    expect(newer.classes()).toContain("text-dimmed");

    expect(healthOfRow("group_unknown_members").attributes("data-health")).toBe(
      "not_looked_yet",
    );
  });

  it("keeps the reason while it looks again", async () => {
    const { hass, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    fireRules({ rules: [{ ...RULES[1]!, looking: true }] });
    await flushPromises();

    const row = wrapper.find('[data-rule="recorder_orphaned_statistics"]');
    expect(row.find("[data-health]").attributes("data-health")).toBe("looking");
    expect(row.find("[data-detail]").text()).toBe("the recorder is not there");
    // The time of the last look keeps its place, so the row keeps its
    // height where the time wraps to a line of its own.
    expect(row.find("[data-time]").classes()).toContain("invisible");
  });

  it("says a rule that did not set up does not run", async () => {
    const { hass } = homeAssistant([], [rule({ state: "failed_to_set_up" })]);
    const { wrapper } = await mountPanel(hass, "/rules");
    const row = wrapper.find("[data-rule]");

    expect(row.find("[data-health]").attributes("data-health")).toBe(
      "failed_to_set_up",
    );
    expect(row.text()).toContain("rule_health.not_running");
    // Nothing to look again with.
    expect(row.find("[data-inspect]").exists()).toBe(false);
  });

  it("filters on what needs attention, also from a link", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules?filter=attention");

    expect(
      wrapper.findAll("[data-rule]").map((row) => row.attributes("data-rule")),
    ).toEqual([
      "lovelace_unknown_entity_references",
      "recorder_orphaned_statistics",
    ]);
  });

  it("follows the filter in the address on the same page", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper, router } = await mountPanel(hass, "/rules");
    const shown = () => wrapper.findAll("[data-rule]").length;
    expect(shown()).toBe(RULES.length);

    await router.push("/rules?filter=attention");
    await flushPromises();
    expect(shown()).toBe(2);

    await router.push("/rules");
    await flushPromises();
    expect(shown()).toBe(RULES.length);
  });

  it("looks again at one rule, looking from the press on", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { hass, callWS, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");
    const row = () =>
      wrapper.find('[data-rule="automation_unknown_entity_references"]');

    await row().find("[data-inspect]").trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/rules/inspect",
      rules: ["automation_unknown_entity_references"],
    });
    expect(row().find("[data-health]").attributes("data-health")).toBe(
      "looking",
    );
    expect(row().find("[data-inspect]").attributes("disabled")).toBeDefined();

    // Done in one go: the subscription never said it started.
    fireRules({
      rules: [
        {
          ...RULES[0]!,
          last_look: look("fine", "2026-11-29T10:01:00+00:00"),
        },
      ],
    });
    await flushPromises();
    expect(row().find("[data-health]").attributes("data-health")).toBe("fine");
  });

  it("lets an older ask that times out leave a newer one be", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { hass, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");
    const row = () =>
      wrapper.find('[data-rule="automation_unknown_entity_references"]');

    await row().find("[data-inspect]").trigger("click");
    await flushPromises();
    fireRules({
      rules: [
        { ...RULES[0]!, last_look: look("fine", "2026-11-29T10:01:00Z") },
      ],
    });
    await flushPromises();

    // Asked again, a little before the first ask runs out.
    vi.advanceTimersByTime(ASKED_FOR - 1_000);
    await row().find("[data-inspect]").trigger("click");
    await flushPromises();
    vi.advanceTimersByTime(1_000);
    await flushPromises();

    expect(row().find("[data-health]").attributes("data-health")).toBe(
      "looking",
    );
  });

  it("keeps a group's button on past a rule that waits for its first look", async () => {
    const { hass, callWS } = homeAssistant(
      [],
      [
        rule({ rule_id: "group_a", domain: "group", last_look: look("fine") }),
        rule({ rule_id: "group_b", domain: "group" }),
      ],
    );
    const { wrapper } = await mountPanel(hass, "/rules");
    const button = () =>
      wrapper.find('[data-group="group"] [data-inspect-group]');

    await button().trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/rules/inspect",
      rules: ["group_a"],
    });
    expect(button().attributes("disabled")).toBeDefined();
  });

  it("keeps a row's ask when a group ask around it is refused", async () => {
    const { hass, state } = homeAssistant(
      [],
      [
        rule({ rule_id: "group_a", domain: "group", last_look: look("fine") }),
        rule({ rule_id: "group_b", domain: "group", last_look: look("fine") }),
      ],
    );
    const { wrapper } = await mountPanel(hass, "/rules");
    const health = () =>
      wrapper
        .find('[data-rule="group_a"] [data-health]')
        .attributes("data-health");

    await wrapper.find('[data-rule="group_a"] [data-inspect]').trigger("click");
    await flushPromises();
    expect(health()).toBe("looking");

    state.refuseInspect = { code: "not_set_up", message: "Not yet." };
    await wrapper
      .find('[data-group="group"] [data-inspect-group]')
      .trigger("click");
    await flushPromises();

    expect(health()).toBe("looking");
  });

  it("has nothing to press for a rule that waits for its first look", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    expect(
      wrapper
        .find('[data-rule="group_unknown_members"] [data-inspect]')
        .attributes("disabled"),
    ).toBeDefined();
  });

  it("stops looking busy when the look never comes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");
    const row = () =>
      wrapper.find('[data-rule="automation_unknown_entity_references"]');

    await row().find("[data-inspect]").trigger("click");
    await flushPromises();
    expect(row().find("[data-health]").attributes("data-health")).toBe(
      "looking",
    );

    vi.advanceTimersByTime(ASKED_FOR);
    await flushPromises();
    expect(row().find("[data-health]").attributes("data-health")).toBe("fine");
  });

  it("looks again at a whole group in one call", async () => {
    const { hass, callWS } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/rules");

    await wrapper
      .find('[data-group="recorder"] [data-inspect-group]')
      .trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/rules/inspect",
      rules: ["recorder_orphaned_statistics"],
    });
  });
});

describe("the scan on Overview", () => {
  it("says when Spook last looked, and what has not yet", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, state } = homeAssistant([], RULES);
    // With a number: like a rule switched on later, that did not look yet.
    state.happiness = happiness({});
    const { wrapper } = await mountPanel(hass, "/");

    const line = wrapper.find("[data-last-look]").text();
    expect(line).toContain("rule_health.scan.last_look");
    expect(line).toContain("5 minutes ago");
    expect(line).toContain('rule_health.scan.not_looked_yet {"count":1}');
  });

  it("leaves what has not looked yet to the hero right after a start", async () => {
    const { hass } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/");

    expect(wrapper.find("[data-first-round-progress]").exists()).toBe(true);
    expect(wrapper.find("[data-last-look]").text()).not.toContain(
      "not_looked_yet",
    );
  });

  it("looks again at every rule, and counts them done", async () => {
    const { hass, callWS, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/");
    const button = () => wrapper.find("[data-scan]");

    await button().trigger("click");
    await flushPromises();
    expect(callWS).toHaveBeenCalledWith({ type: "spook/rules/inspect" });
    // Waiting for the looks to start: nothing to press again. The rule
    // that waits for its first look is not counted: it lets the ask go.
    expect(button().attributes("disabled")).toBeDefined();
    expect(wrapper.find("[data-progress]").text()).toContain(
      '{"done":0,"total":4}',
    );

    fireRules({ rules: RULES.map((item) => ({ ...item, looking: true })) });
    await flushPromises();
    expect(wrapper.find("[data-progress]").text()).toContain(
      '{"done":0,"total":5}',
    );

    for (const [index, item] of RULES.slice(0, 2).entries()) {
      fireRules({
        rules: [
          { ...item, last_look: look("fine", `2026-11-29T10:0${index}:00Z`) },
        ],
      });
      await flushPromises();
    }
    expect(wrapper.find("[data-progress]").text()).toContain(
      '{"done":2,"total":5}',
    );
    expect(button().attributes("disabled")).toBeDefined();

    fireRules({ rules: RULES.slice(2) });
    await flushPromises();
    expect(wrapper.find("[data-progress]").exists()).toBe(false);
    expect(button().attributes("disabled")).toBeUndefined();
  });

  it("counts a rule that already looks by its look, not by a guess", async () => {
    const { hass, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/");
    const button = () => wrapper.find("[data-scan]");
    const busy = { ...RULES[0]!, looking: true };

    // One rule looks on its own when the scan is asked.
    fireRules({ rules: [busy] });
    await flushPromises();
    await button().trigger("click");
    await flushPromises();

    // Every other rule looks and is done, the first one still looks: the
    // scan waits for it.
    fireRules({
      rules: RULES.slice(1).map((item, index) => ({
        ...item,
        last_look: look("fine", `2026-11-29T10:0${index}:00Z`),
      })),
    });
    await flushPromises();
    expect(button().attributes("disabled")).toBeDefined();

    // Its look ends, and so does the scan. Whether the backend looks once
    // more after it, its answer does not say: nothing waits on a guess.
    fireRules({
      rules: [
        {
          ...busy,
          looking: false,
          last_look: look("fine", "2026-11-29T10:09:00Z"),
        },
      ],
    });
    await flushPromises();
    expect(button().attributes("disabled")).toBeUndefined();
  });

  it("follows the look of the only rule, when it already looks", async () => {
    const only = rule({ last_look: look("fine") });
    const { hass, callWS, fireRules } = homeAssistant([], [only]);
    const { wrapper } = await mountPanel(hass, "/");
    const button = () => wrapper.find("[data-scan]");

    fireRules({ rules: [{ ...only, looking: true }] });
    await flushPromises();
    await button().trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({ type: "spook/rules/inspect" });
    expect(button().attributes("disabled")).toBeDefined();
    expect(wrapper.find("[data-progress]").text()).toContain(
      '{"done":0,"total":1}',
    );

    fireRules({
      rules: [{ ...only, last_look: look("fine", "2026-11-29T10:09:00Z") }],
    });
    await flushPromises();
    expect(button().attributes("disabled")).toBeUndefined();
  });

  it("starts the scan over when every rule comes anew", async () => {
    const { hass, state, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/");
    const addEventListener = vi.mocked(hass.connection.addEventListener);
    // Every page part that follows Home Assistant hears it came back.
    const reconnected = () => {
      for (const [event, listener] of addEventListener.mock.calls) {
        if (event === "ready") {
          (listener as () => void)();
        }
      }
    };

    fireRules({ rules: RULES.map((item) => ({ ...item, looking: true })) });
    await flushPromises();
    expect(wrapper.find("[data-progress]").text()).toContain(
      '{"done":0,"total":5}',
    );

    // Back with two rules less, two of them looking: a scan of their own.
    state.rules = RULES.slice(0, 3).map((item, index) => ({
      ...item,
      looking: index < 2,
    }));
    reconnected();
    await flushPromises();
    expect(wrapper.find("[data-progress]").text()).toContain(
      '{"done":0,"total":2}',
    );
  });

  it("has nothing to press when no rule can look", async () => {
    const { hass } = homeAssistant(
      [],
      [
        rule({ rule_id: "a", enabled: false, state: "switched_off" }),
        rule({ rule_id: "b", state: "failed_to_set_up" }),
        rule({ rule_id: "c" }),
      ],
    );
    const { wrapper } = await mountPanel(hass, "/");

    expect(wrapper.find("[data-scan]").attributes("disabled")).toBeDefined();
  });

  it("links to what needs attention, and says nothing when all is fine", async () => {
    const { hass, fireRules } = homeAssistant([], RULES);
    const { wrapper } = await mountPanel(hass, "/");

    const line = wrapper.find("[data-attention]");
    expect(line.text()).toContain('rule_health.attention {"count":2}');
    expect(line.attributes("href")).toBe("/repairs/checks?filter=attention");

    fireRules({
      rules: RULES.slice(1, 3).map((item) => ({
        ...item,
        last_look: look("fine"),
      })),
    });
    await flushPromises();
    expect(wrapper.find("[data-attention]").exists()).toBe(false);
  });

  it("waits for Home Assistant to start, with nothing to press", async () => {
    const { hass, state } = homeAssistant([], RULES);
    state.refuseSubscribe = { code: "not_set_up", message: "Not yet." };
    const { wrapper } = await mountPanel(hass, "/");

    expect(wrapper.find("[data-scan]").attributes("disabled")).toBeDefined();
    expect(wrapper.find("[data-last-look]").text()).toContain(
      "rule_health.scan.problems.not_set_up",
    );
  });
});

// Last: its toast stays on the page, and would count down in the tests
// after it, under their fake clock.
describe("a look refused", () => {
  it("says so when the look is refused", async () => {
    const { hass, state } = homeAssistant([], RULES);
    state.refuseInspect = { code: "not_set_up", message: "Not yet." };
    const { wrapper } = await mountPanel(hass, "/rules");
    const row = () =>
      wrapper.find('[data-rule="automation_unknown_entity_references"]');

    await row().find("[data-inspect]").trigger("click");
    await flushPromises();

    expect(document.body.textContent).toContain("rule_health.refused");
    expect(row().find("[data-health]").attributes("data-health")).toBe("fine");
  });
});
