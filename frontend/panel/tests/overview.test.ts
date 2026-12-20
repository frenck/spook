import {
  enableAutoUnmount,
  flushPromises,
  type DOMWrapper,
  type VueWrapper,
} from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RepairsIssue } from "@spook/shared/repairs";
import type { HappinessFound } from "@spook/shared/websocket/happiness-list-found";
import type { SpookHappiness } from "@spook/shared/websocket/happiness-subscribe";
import { TICK } from "../src/composables/now";
import { RETRY_AFTER } from "../src/composables/rules";
import {
  check,
  happiness,
  homeAssistant,
  issue,
  mountPanel,
  rule,
} from "./home-assistant";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

// The clock is one for the whole panel. A panel left mounted keeps it running
// on the timer of its own test. Last, so it runs first: before the page is
// emptied above.
enableAutoUnmount(afterEach);

const ghostOf = (wrapper: VueWrapper) =>
  wrapper.find("svg.spook-ghost").attributes("data-mood");

/** A lived-in home: a few things failing in two lenses, a few left out. */
const LIVED_IN = happiness(
  {
    automation_unknown_entity_references: check({
      lens: "configuration",
      part: "automations",
      spook_rule: true,
      state: "failed",
      credit: 0,
      gain: 2,
    }),
    automation_unknown_icons: check({
      lens: "configuration",
      part: "automations",
      spook_rule: true,
      weight: 1,
    }),
    integration_setup_failed: check({ state: "failed", credit: 0, gain: 3 }),
    integration_retrying: check({ state: "failed", weight: 1, gain: 1 }),
    integration_missing: check(),
    integration_needs_reauth: check({ state: "off", credit: null }),
    low_batteries: check({
      weight: 1,
      state: "nothing_to_look_at",
      credit: null,
    }),
    home_assistant_age: check({
      lens: "up_to_date",
      weight: 5,
      state: "failed",
      credit: 0.7,
      gain: 2,
    }),
    leaked_password: check({
      lens: "secure",
      weight: 5,
      cap: 74,
      state: "could_not_look",
      credit: null,
    }),
    repairs_from_integrations: check({
      state: "ignored",
      credit: null,
      findings_ignored: 2,
    }),
  },
  {
    number: 86,
    total: 86,
    mood: "happy",
    scores: { configuration: 75, reliable: 64, up_to_date: 88, secure: null },
  },
);

describe("the overview", () => {
  it("says in one line how much there is to tidy, and none of it urgent", async () => {
    const { hass } = homeAssistant([
      issue({ issue_id: "one" }),
      issue({ issue_id: "two" }),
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

    // Ignored ones, other integrations' and people's own are not in it.
    const found = wrapper.find("[data-found]");
    expect(found.find("[data-found-tidy]").text()).toBe(
      '<component.spook.config_panel.overview.found.to_tidy {"count":2}>',
    );
    expect(found.text()).toContain(
      "<component.spook.config_panel.overview.found.none_urgent>",
    );
    expect(found.find("[data-found-urgent]").exists()).toBe(false);
    expect(found.attributes("href")).toBe("/repairs/findings");
  });

  it("says what needs you soon, and only that in colour", async () => {
    const { hass } = homeAssistant([
      issue({ issue_id: "one" }),
      issue({ issue_id: "two", severity: "error" }),
      issue({ issue_id: "three", severity: "critical" }),
    ]);

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-found-tidy]").text()).toBe(
      '<component.spook.config_panel.overview.found.to_tidy {"count":3}>',
    );
    const urgent = wrapper.find("[data-found-urgent]");
    expect(urgent.text()).toBe(
      '<component.spook.config_panel.overview.found.urgent {"count":2}>',
    );
    expect(urgent.classes()).toContain("text-error");
    expect(wrapper.find("[data-found-tidy]").classes()).not.toContain(
      "text-warning",
    );
  });

  it("has nothing to tidy in a tidy home", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-found]").text()).toBe(
      "<component.spook.config_panel.overview.found.nothing>",
    );
    // Nothing to tidy: the ghost takes a nap.
    expect(
      wrapper.find("[data-found-asleep] svg").attributes("data-mood"),
    ).toBe("asleep");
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

    expect(wrapper.find("[data-found-tidy]").text()).toBe(
      '<component.spook.config_panel.overview.found.to_tidy {"count":1}>',
    );
  });

  it("says so when Spook is not loaded", async () => {
    const { hass, callWS } = homeAssistant();
    callWS.mockRejectedValue({ code: "not_loaded", message: "Not loaded" });

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.text()).toContain(
      "<component.spook.config_panel.problems.not_loaded>",
    );
    expect(wrapper.find("[data-found]").exists()).toBe(false);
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

describe("Spook's happiness on the overview", () => {
  it("shows the number in his voice, and the ghost in the mood", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = LIVED_IN;

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-number]").attributes("data-number")).toBe("86");
    expect(wrapper.find("[data-state-title]").text()).toBe(
      '<component.spook.config_panel.happiness.hero.number {"number":86}>',
    );
    expect(wrapper.find("[data-mood-name]").text()).toBe(
      "<component.spook.entity.sensor.happiness_mood.state.happy>",
    );
    expect(ghostOf(wrapper)).toBe("happy");
    // The number once, in the sentence: not on its own above it too.
    expect(wrapper.find("[data-happiness]").text()).not.toMatch(/^86/);
  });

  it("is over the moon with a home where everything passes", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = happiness({
      integration_missing: check(),
      low_disk_space: check({ lens: "system", weight: 5, cap: 74 }),
    });

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-number]").attributes("data-number")).toBe("100");
    expect(ghostOf(wrapper)).toBe("over-the-moon");
    expect(wrapper.find("[data-cap]").exists()).toBe(false);
    expect(wrapper.find("[data-confidence]").text()).toBe(
      '<component.spook.config_panel.happiness.confidence.based_on {"counted":2,"checks":2}>',
    );
    expect(wrapper.find('[data-lens="system"] [data-lens-meta]').text()).toBe(
      '<component.spook.config_panel.happiness.lenses.passing {"passed":1,"counted":1}>',
    );
  });

  it("wears the calm face for okay, the one a dashboard shows too", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = happiness({}, { number: 80, total: 80, mood: "okay" });

    const { wrapper } = await mountPanel(hass);

    expect(ghostOf(wrapper)).toBe("content");
  });

  it("says how sure the number is", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = LIVED_IN;

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-confidence]").text()).toBe(
      [
        '<component.spook.config_panel.happiness.confidence.based_on {"counted":6,"checks":9}>',
        '<component.spook.config_panel.happiness.confidence.off {"count":1}>',
        '<component.spook.config_panel.happiness.confidence.could_not_look {"count":1}>',
        '<component.spook.config_panel.happiness.confidence.findings_ignored {"count":2}>',
      ].join(" · "),
    );
  });

  it("says which check holds the number down, by its name", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = happiness(
      {
        automatic_backup_works: check({
          lens: "recoverable",
          weight: 5,
          cap: 74,
          state: "failed",
          credit: 0,
          gain: 26,
        }),
      },
      {
        number: 74,
        total: 93,
        mood: "uneasy",
        cap: { value: 74, check: "automatic_backup_works" },
      },
    );

    const { wrapper } = await mountPanel(hass);

    const cap = wrapper.find("[data-cap]");
    expect(cap.text()).toContain(
      '<component.spook.config_panel.happiness.hero.capped {"total":93,"number":74,"check":"<component.spook.config_panel.happiness.checks.automatic_backup_works.name>"}>',
    );
    expect(cap.find("a").attributes("href")).toBe(
      "https://spook.boo/happiness?utm_source=spook&utm_medium=referral&utm_campaign=spook_integration#caps",
    );
  });

  it("is still getting to know the home right after a start", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-number]").exists()).toBe(false);
    expect(wrapper.find("[data-state-title]").text()).toBe(
      "<component.spook.config_panel.happiness_card.looking>",
    );
    expect(wrapper.find("[data-happiness]").text()).toContain(
      "<component.spook.config_panel.happiness.hero.looking>",
    );
    expect(wrapper.find("[data-confidence]").exists()).toBe(false);
    expect(wrapper.find("[data-lens]").exists()).toBe(false);
    expect(ghostOf(wrapper)).toBe("looking");
  });

  it("shows the number the moment the home settled", async () => {
    const { hass, fireHappiness } = homeAssistant();
    const { wrapper } = await mountPanel(hass);

    fireHappiness({ happiness: LIVED_IN });
    await flushPromises();

    expect(wrapper.find("[data-number]").attributes("data-number")).toBe("86");
    expect(wrapper.findAll("[data-lens]")).toHaveLength(6);
  });

  it("draws the number as a ring around the ghost", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = LIVED_IN;
    const { wrapper } = await mountPanel(hass);

    const ring = wrapper.find(".score-ring");
    expect(ring.attributes("data-score")).toBe("86");
    expect(ring.find("[data-score-arc]").attributes("stroke-dasharray")).toBe(
      "86 100",
    );
    // The ghost sits in it, and the ring is no second way to say the number.
    expect(ring.find("svg.spook-ghost").exists()).toBe(true);
    expect(ring.find("svg").attributes("aria-hidden")).toBe("true");
  });

  it("paints nothing of the ring at a score of 0", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = { ...LIVED_IN, number: 0 };
    const { wrapper } = await mountPanel(hass);

    const arc = wrapper.find("[data-score-arc]");
    expect(arc.attributes("stroke-dasharray")).toBe("0 100");
    expect(arc.attributes("stroke-linecap")).toBe("butt");
  });

  it("draws only the ring's track without a number", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass);

    const ring = wrapper.find(".score-ring");
    expect(ring.attributes("data-score")).toBeUndefined();
    expect(ring.find("[data-score-arc]").exists()).toBe(false);
  });

  describe("right after a start", () => {
    const LOOKED = {
      finished: "2026-11-29T10:00:00+00:00",
      outcome: "fine" as const,
      detail: null,
      left_out: 0,
    };
    const firstRound = (looked: number) => [
      ...Array.from({ length: looked }, (_, index) =>
        rule({ rule_id: `looked_${index}`, last_look: LOOKED }),
      ),
      ...Array.from({ length: 4 - looked }, (_, index) =>
        rule({ rule_id: `waits_${index}` }),
      ),
      // Off: it is not coming, so it is not waited for.
      rule({ rule_id: "off", state: "switched_off", enabled: false }),
    ];

    it("fills the ring with the checks that had their first look", async () => {
      const { hass } = homeAssistant([], firstRound(1));
      const { wrapper } = await mountPanel(hass);

      const ring = wrapper.find(".score-ring");
      expect(ring.attributes("data-first-round")).toBe("");
      expect(ring.attributes("data-score")).toBe("25");
      expect(wrapper.find("[data-first-round-progress]").text()).toBe(
        '<component.spook.config_panel.happiness.hero.first_round {"done":1,"total":4}>',
      );
      expect(ghostOf(wrapper)).toBe("looking");
      // Said once, in the hero: not again in the line below it.
      expect(wrapper.find("[data-last-look]").text()).not.toContain(
        "not_looked_yet",
      );
    });

    it("shows only the track before the first look", async () => {
      const { hass } = homeAssistant([], firstRound(0));
      const { wrapper } = await mountPanel(hass);

      const ring = wrapper.find(".score-ring");
      expect(ring.attributes("data-first-round")).toBe("");
      expect(ring.find("[data-score-arc]").exists()).toBe(false);
    });

    it("says it is almost there once every check had its look", async () => {
      const { hass } = homeAssistant([], firstRound(4));
      const { wrapper } = await mountPanel(hass);

      expect(wrapper.find(".score-ring").attributes("data-score")).toBe("100");
      expect(wrapper.find("[data-happiness]").text()).toContain(
        "<component.spook.config_panel.happiness.hero.almost>",
      );
      expect(wrapper.find("[data-first-round-progress]").exists()).toBe(false);
    });

    it("hops when the number ends the wait, almost there too", async () => {
      const { hass, fireHappiness } = homeAssistant([], firstRound(4));
      const { wrapper } = await mountPanel(hass);

      fireHappiness({ happiness: LIVED_IN });
      await flushPromises();

      expect(wrapper.find("[data-reaction]").attributes("data-reaction")).toBe(
        "hop",
      );
    });

    it("has no round before Spook said he has no number", async () => {
      // Like while Home Assistant starts: no word on the happiness yet.
      const { hass, state } = homeAssistant([], firstRound(1));
      state.refuseHappiness = { code: "not_set_up", message: "Starting" };
      const { wrapper } = await mountPanel(hass);

      const ring = wrapper.find(".score-ring");
      expect(ring.attributes("data-first-round")).toBeUndefined();
      expect(ring.find("[data-score-arc]").exists()).toBe(false);
      expect(wrapper.find("[data-first-round-progress]").exists()).toBe(false);
    });

    it("hops when the number ends the wait", async () => {
      const { hass, fireHappiness } = homeAssistant([], firstRound(3));
      const { wrapper } = await mountPanel(hass);

      fireHappiness({ happiness: LIVED_IN });
      await flushPromises();

      const ring = wrapper.find(".score-ring");
      expect(ring.attributes("data-first-round")).toBeUndefined();
      expect(ring.attributes("data-score")).toBe("86");
      expect(wrapper.find("[data-reaction]").attributes("data-reaction")).toBe(
        "hop",
      );
    });
  });

  it("moves the ghost once when the number moves, up or down", async () => {
    const { hass, fireHappiness } = homeAssistant();
    const { wrapper } = await mountPanel(hass);
    const reaction = () =>
      wrapper.find("[data-reaction]").attributes("data-reaction");

    // The first number is no change: he does not move for it.
    fireHappiness({ happiness: LIVED_IN });
    await flushPromises();
    expect(wrapper.find("[data-reaction]").exists()).toBe(false);

    fireHappiness({ happiness: { ...LIVED_IN, number: 90 } });
    await flushPromises();
    expect(reaction()).toBe("hop");
    expect(wrapper.find(".score-ring").attributes("data-score")).toBe("90");

    // Done moving, ready for the next one.
    await wrapper.find("[data-reaction]").trigger("animationend");
    expect(wrapper.find("[data-reaction]").exists()).toBe(false);

    fireHappiness({ happiness: { ...LIVED_IN, number: 80 } });
    await flushPromises();
    expect(reaction()).toBe("dip");
  });

  it("stays calm in a home where nothing counts", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = happiness(
      {},
      {
        number: null,
        total: null,
        mood: null,
        scores: {
          configuration: null,
          reliable: null,
          up_to_date: null,
          recoverable: null,
          secure: null,
          system: null,
        },
      },
    );

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-state-title]").text()).toBe(
      "<component.spook.config_panel.happiness.hero.no_score.title>",
    );
    expect(ghostOf(wrapper)).toBe("content");
  });

  it("looks around while a look runs, and keeps the number", async () => {
    // A rule that looked before, so a look can be asked of it.
    const looked = rule({
      last_look: {
        finished: "2026-11-29T10:00:00+00:00",
        outcome: "fine",
        detail: null,
        left_out: 0,
      },
    });
    const { hass, state } = homeAssistant([], [looked]);
    state.happiness = LIVED_IN;
    const { wrapper } = await mountPanel(hass);

    await wrapper.find("[data-scan]").trigger("click");
    await flushPromises();

    expect(ghostOf(wrapper)).toBe("looking");
    expect(wrapper.find("[data-number]").attributes("data-number")).toBe("86");
  });

  it("says when Spook went, and comes back with it", async () => {
    vi.useFakeTimers();
    const { hass, state, fireHappiness, followsHappiness } = homeAssistant();
    state.happiness = LIVED_IN;
    const { wrapper } = await mountPanel(hass);

    fireHappiness({ not_loaded: true });
    await flushPromises();

    expect(followsHappiness()).toBe(false);
    expect(wrapper.find("[data-number]").exists()).toBe(false);
    expect(wrapper.find("[data-happiness]").text()).toContain(
      "<component.spook.config_panel.happiness.problems.not_loaded>",
    );

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(followsHappiness()).toBe(true);
    expect(wrapper.find("[data-number]").attributes("data-number")).toBe("86");
  });

  it("starts over after a reconnect", async () => {
    const { hass, state } = homeAssistant();
    const { wrapper } = await mountPanel(hass);
    // Every part of the page that follows Home Assistant listens for it.
    const reconnect = () => {
      for (const [event, listener] of vi.mocked(
        hass.connection.addEventListener,
      ).mock.calls) {
        if (event === "ready") {
          (listener as () => void)();
        }
      }
    };

    state.happiness = LIVED_IN;
    reconnect();
    await flushPromises();

    expect(wrapper.find("[data-number]").attributes("data-number")).toBe("86");
  });

  it("lets go of the number when following it again fails", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = LIVED_IN;
    const { wrapper } = await mountPanel(hass);
    expect(wrapper.find("[data-number]").attributes("data-number")).toBe("86");

    // Home Assistant came back, and does not know Spook's commands yet.
    state.refuseHappiness = { code: "unknown_command", message: "Unknown" };
    for (const [event, listener] of vi.mocked(hass.connection.addEventListener)
      .mock.calls) {
      if (event === "ready") {
        (listener as () => void)();
      }
    }
    await flushPromises();

    expect(wrapper.find("[data-number]").exists()).toBe(false);
    expect(wrapper.find("[data-lens]").exists()).toBe(false);
    expect(wrapper.find("[data-happiness]").text()).toContain(
      "<component.spook.config_panel.happiness.problems.not_loaded>",
    );
  });

  it("loads the names of the lenses and the moods", async () => {
    const { hass } = homeAssistant();

    await mountPanel(hass);

    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("entity", "spook");
  });
});

describe("the lenses on the overview", () => {
  const mounted = async () => {
    const { hass, state } = homeAssistant();
    state.happiness = LIVED_IN;
    return (await mountPanel(hass)).wrapper;
  };

  it("shows every lens with its score, or that it is not scored", async () => {
    const wrapper = await mounted();

    const tiles = wrapper.findAll("[data-lens]");
    expect(tiles.map((tile) => tile.attributes("data-lens"))).toEqual([
      "configuration",
      "reliable",
      "up_to_date",
      "recoverable",
      "secure",
      "system",
    ]);
    const tile = (lens: string) => wrapper.find(`[data-lens="${lens}"]`);
    expect(tile("reliable").find("[data-lens-score]").text()).toBe("64");
    expect(tile("reliable").text()).toContain(
      "<component.spook.entity.sensor.happiness_reliable.name>",
    );
    expect(tile("reliable").find("[data-lens-meta]").text()).toBe(
      '<component.spook.config_panel.happiness_card.to_look_at {"count":2}>',
    );
    expect(tile("secure").find("[data-lens-score]").text()).toBe(
      "<component.spook.config_panel.happiness_card.no_score>",
    );
    expect(tile("system").find("[data-lens-meta]").text()).toBe(
      "<component.spook.config_panel.happiness.lenses.not_counting.not_for_home>",
    );
    // Why the secure lens has no score: its one check could not look.
    expect(tile("secure").find("[data-lens-meta]").text()).toBe(
      "<component.spook.config_panel.happiness.lenses.not_counting.could_not_look>",
    );
  });

  it("gives every score a ring, in Spook's colour only when it needs a look", async () => {
    const wrapper = await mounted();

    const ring = (lens: string) =>
      wrapper.find(`[data-lens="${lens}"] [data-lens-ring]`);
    expect(ring("reliable").attributes("data-score")).toBe("64");
    expect(ring("reliable").find("[data-score-arc]").exists()).toBe(true);
    // Worth a look takes Spook's colour: orange is for what is urgent.
    expect(ring("reliable").attributes("data-lens-ring")).toBe("look");
    expect(ring("reliable").classes().join(" ")).not.toContain("warning");
    expect(ring("recoverable").attributes("data-lens-ring")).toBe("calm");
    expect(ring("recoverable").classes()).toContain(
      "[--score-ring:var(--ui-text-dimmed)]",
    );
    // Without a score, only the track: no arc that pretends a zero.
    expect(ring("secure").find("[data-score-arc]").exists()).toBe(false);
  });

  it("opens one lens in place, its failing checks biggest gain first", async () => {
    const wrapper = await mounted();
    expect(wrapper.find("[data-lens-detail]").exists()).toBe(false);

    await wrapper.find('[data-lens="reliable"]').trigger("click");

    const detail = wrapper.find("[data-lens-detail]");
    expect(
      wrapper.find('[data-lens="reliable"]').attributes("aria-expanded"),
    ).toBe("true");
    expect(
      detail
        .findAll('[data-group="failing"] [data-check]')
        .map((row) => row.attributes("data-check")),
    ).toEqual(["integration_setup_failed", "integration_retrying"]);
    expect(
      detail
        .findAll('[data-group="left_out"] [data-check]')
        .map((row) => row.attributes("data-check-state")),
    ).toEqual(["off", "ignored"]);
    expect(
      detail.find('[data-check="integration_setup_failed"]').text(),
    ).toContain(
      "<component.spook.config_panel.happiness.checks.integration_setup_failed.failing.name>",
    );
    expect(
      detail
        .find(
          'a[href="https://spook.boo/happiness?utm_source=spook&utm_medium=referral&utm_campaign=spook_integration#reliable"]',
        )
        .exists(),
    ).toBe(true);

    // Another lens takes its place, the same one again closes it.
    await wrapper.find('[data-lens="up_to_date"]').trigger("click");
    expect(
      wrapper
        .find('[data-lens-detail] [data-check="home_assistant_age"]')
        .text(),
    ).toContain(
      '<component.spook.config_panel.happiness.lenses.kept {"percent":70}>',
    );
    await wrapper.find('[data-lens="up_to_date"]').trigger("click");
    expect(wrapper.find("[data-lens-detail]").exists()).toBe(false);
  });

  it("keeps what passes, and what does not apply, folded away until asked", async () => {
    const wrapper = await mounted();
    await wrapper.find('[data-lens="reliable"]').trigger("click");

    expect(wrapper.find('[data-group="passing"]').exists()).toBe(false);
    expect(wrapper.find('[data-group="not_applying"]').exists()).toBe(false);

    await wrapper.find('[data-unfold="passing"]').trigger("click");

    expect(
      wrapper
        .findAll('[data-group="passing"] [data-check]')
        .map((row) => row.attributes("data-check")),
    ).toEqual(["integration_missing"]);
    // Passing, it goes by the name that says what passing is.
    expect(
      wrapper.find('[data-group="passing"] [data-check]').text(),
    ).toContain(
      "<component.spook.config_panel.happiness.checks.integration_missing.name>",
    );
    expect(wrapper.find('[data-group="not_applying"]').exists()).toBe(false);

    await wrapper.find('[data-unfold="not_applying"]').trigger("click");

    expect(
      wrapper
        .find('[data-group="not_applying"] [data-check]')
        .attributes("data-check"),
    ).toBe("low_batteries");
  });

  it("names Spook's rules the way the Rules page does, with the parts", async () => {
    const wrapper = await mounted();

    await wrapper.find('[data-lens="configuration"]').trigger("click");

    expect(
      wrapper
        .find('[data-check="automation_unknown_entity_references"]')
        .text(),
    ).toContain(
      "<component.spook.config_panel.rules.automation_unknown_entity_references.name>",
    );
    expect(
      wrapper
        .findAll("[data-part]")
        .map((part) => part.attributes("data-part")),
    ).toEqual(["automations", "dashboards", "helpers"]);
  });
});

describe("what would cheer Spook up most", () => {
  /** A home with four things failing, and one noticed. */
  const HAUNTED = happiness(
    {
      integration_retrying: check({ state: "failed", weight: 1, gain: 1 }),
      automatic_backup_works: check({
        lens: "recoverable",
        weight: 5,
        state: "failed",
        credit: 0,
        gain: 12,
      }),
      automation_unknown_entity_references: check({
        lens: "configuration",
        part: "automations",
        spook_rule: true,
        state: "failed",
        credit: 0,
        gain: 2,
      }),
      restart_waiting: check({
        lens: "up_to_date",
        weight: 1,
        state: "failed",
        gain: 0,
      }),
      unused_blueprints: check({
        lens: "configuration",
        part: "automations",
        spook_rule: true,
        noticed: true,
        weight: 0,
        state: "failed",
      }),
    },
    { number: 80, total: 80, mood: "okay" },
  );

  const mounted = async (home = HAUNTED, issues: RepairsIssue[] = []) => {
    const { hass, state } = homeAssistant(issues);
    state.happiness = home;
    return (await mountPanel(hass)).wrapper;
  };

  const shown = (wrapper: VueWrapper) =>
    wrapper
      .findAll("[data-cheer] [data-check]")
      .map((row) => row.attributes("data-check"));

  it("leads with the biggest gain, and keeps the rest one press away", async () => {
    const wrapper = await mounted();

    expect(shown(wrapper)).toEqual(["automatic_backup_works"]);
    const lead = wrapper.find("[data-cheer] [data-lead]");
    expect(lead.attributes("data-check")).toBe("automatic_backup_works");
    expect(lead.find("[data-gain]").text()).toBe(
      '<component.spook.config_panel.happiness.cheer.gain {"gain":12}>',
    );
    expect(lead.find("[data-check-lens]").text()).toBe(
      "<component.spook.entity.sensor.happiness_recoverable.name>",
    );
    expect(wrapper.find("[data-cheer-all]").text()).toBe(
      '<component.spook.config_panel.happiness.cheer.show_more {"count":3}>',
    );

    await wrapper.find("[data-cheer-all]").trigger("click");

    expect(shown(wrapper)).toEqual([
      "automatic_backup_works",
      "automation_unknown_entity_references",
      "integration_retrying",
      "restart_waiting",
    ]);
  });

  it("makes the way of what to do next the button of the page", async () => {
    const wrapper = await mounted();

    const way = wrapper.find("[data-cheer] [data-lead] [data-way-page]");
    expect(way.classes()).toContain("bg-primary");
    // The rest keep their small, quiet way.
    await wrapper.find("[data-cheer-all]").trigger("click");
    expect(
      wrapper
        .find(
          '[data-cheer] [data-check="automation_unknown_entity_references"] [data-way-issues]',
        )
        .classes(),
    ).not.toContain("bg-primary");
  });

  it("puts the lens in a chip, and keeps orange off what is not urgent", async () => {
    const wrapper = await mounted();
    await wrapper.find("[data-cheer-all]").trigger("click");

    expect(wrapper.find("[data-cheer]").html()).not.toContain("uppercase");
    expect(wrapper.find("[data-cheer] .text-warning").exists()).toBe(false);
  });

  it("names a failing check after what is wrong, not after passing", async () => {
    const wrapper = await mounted();

    const row = wrapper.find(
      '[data-cheer] [data-check="automatic_backup_works"]',
    );
    expect(row.text()).toContain(
      "<component.spook.config_panel.happiness.checks.automatic_backup_works.failing.name>",
    );
    expect(row.text()).toContain(
      "<component.spook.config_panel.happiness.checks.automatic_backup_works.failing.description>",
    );
    expect(row.text()).not.toContain(
      "<component.spook.config_panel.happiness.checks.automatic_backup_works.name>",
    );
  });

  it("goes by the name of a check without a failing name", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = HAUNTED;
    // Like "Low disk space": it reads the same either way.
    const localize = vi.mocked(hass.localize).getMockImplementation()!;
    vi.mocked(hass.localize).mockImplementation((key, values) =>
      key.includes(".failing.") ? "" : localize(key, values),
    );

    const { wrapper } = await mountPanel(hass);
    await wrapper.find("[data-cheer-all]").trigger("click");

    const row = wrapper.find(
      '[data-cheer] [data-check="integration_retrying"]',
    );
    expect(row.text()).toContain(
      "<component.spook.config_panel.happiness.checks.integration_retrying.name>",
    );
    expect(row.text()).toContain(
      "<component.spook.config_panel.happiness.checks.integration_retrying.description>",
    );
  });

  it("says what one of Spook's rules found, the worst first", async () => {
    const wrapper = await mounted(HAUNTED, [
      issue(),
      issue({
        issue_id: "automation_unknown_entity_references_automation.hall",
        severity: "error",
        translation_placeholders: { automation: "Hall" },
      }),
      issue({
        issue_id: "automation_unknown_entity_references_automation.porch",
        translation_placeholders: { automation: "Porch" },
      }),
      // Ignored: not what it found now.
      issue({
        issue_id: "automation_unknown_entity_references_automation.attic",
        ignored: true,
        translation_placeholders: { automation: "Attic" },
      }),
      // Another rule's.
      issue({
        issue_id: "script_unknown_entity_references_script.wake_up",
        translation_key: "script_unknown_entity_references",
      }),
    ]);
    await wrapper.find("[data-cheer-all]").trigger("click");

    const row = wrapper.find(
      '[data-cheer] [data-check="automation_unknown_entity_references"]',
    );
    expect(row.text()).toContain(
      '<component.spook.issues.automation_unknown_entity_references.title {"automation":"Hall"}>',
    );
    expect(row.text()).toContain(
      '<component.spook.config_panel.happiness.cheer.more {"count":2}>',
    );
    expect(row.text()).not.toContain(
      "<component.spook.config_panel.rules.automation_unknown_entity_references.name>",
    );
  });

  it("says no more than the one thing a rule found, when it is one", async () => {
    const wrapper = await mounted(HAUNTED, [issue()]);
    await wrapper.find("[data-cheer-all]").trigger("click");

    const row = wrapper.find(
      '[data-cheer] [data-check="automation_unknown_entity_references"]',
    );
    expect(row.text()).toContain(
      '<component.spook.issues.automation_unknown_entity_references.title {"automation":"Lights"}>',
    );
    expect(row.text()).not.toContain("happiness.cheer.more");
  });

  it("goes by the rule's name while it has no issue to show", async () => {
    const wrapper = await mounted();
    await wrapper.find("[data-cheer-all]").trigger("click");

    expect(
      wrapper
        .find(
          '[data-cheer] [data-check="automation_unknown_entity_references"]',
        )
        .text(),
    ).toContain(
      "<component.spook.config_panel.rules.automation_unknown_entity_references.name>",
    );
  });

  it("shows the rest when asked, without a gain where there is none", async () => {
    const wrapper = await mounted();

    await wrapper.find("[data-cheer-all]").trigger("click");

    expect(shown(wrapper)).toHaveLength(4);
    expect(
      wrapper
        .find('[data-cheer] [data-check="restart_waiting"] [data-gain]')
        .exists(),
    ).toBe(false);
  });

  it("leads from Spook's rule to its issues and to the rule", async () => {
    const wrapper = await mounted();
    await wrapper.find("[data-cheer-all]").trigger("click");
    const row = wrapper.find(
      '[data-cheer] [data-check="automation_unknown_entity_references"]',
    );

    expect(row.find("[data-way-issues]").attributes("href")).toBe(
      "/repairs/findings?rule=automation_unknown_entity_references",
    );
    expect(row.find("[data-way-rule]").attributes("href")).toBe(
      "/repairs/checks?rule=automation_unknown_entity_references",
    );
  });

  it("leads from another check to where Home Assistant solves it", async () => {
    const wrapper = await mounted();

    const way = wrapper.find(
      '[data-cheer] [data-check="automatic_backup_works"] [data-way-page]',
    );
    expect(way.attributes("data-way-page")).toBe("backups");
    expect(way.attributes("href")).toBe("/config/backup/overview");
  });

  it("says nothing is haunting him when nothing fails", async () => {
    const wrapper = await mounted(happiness({ integration_missing: check() }));

    expect(wrapper.find("[data-cheer-empty]").text()).toBe(
      "<component.spook.config_panel.happiness.cheer.empty>",
    );
  });

  it("is not there in a home where nothing counts", async () => {
    const wrapper = await mounted(
      happiness({}, { number: null, total: null, mood: null }),
    );

    expect(wrapper.find("[data-cheer]").exists()).toBe(false);
  });

  it("lists the things he noticed apart, never with a gain", async () => {
    const wrapper = await mounted();

    const noticed = wrapper.find("[data-noticed]");
    expect(
      noticed
        .findAll("[data-check]")
        .map((row) => row.attributes("data-check")),
    ).toEqual(["unused_blueprints"]);
    expect(noticed.find("[data-gain]").exists()).toBe(false);
    // Worth a look, not broken: no warning on it.
    expect(noticed.find(".text-warning").exists()).toBe(false);
    expect(noticed.find("[data-way-issues]").exists()).toBe(true);
    expect(shown(wrapper)).not.toContain("unused_blueprints");
  });

  it("shows what does not count yet first, and that it does not", async () => {
    const wrapper = await mounted(
      happiness({
        integration_missing: check(),
        low_batteries: check({
          weight: 1,
          waiting: 2,
          counts_at: "2026-12-12T07:00:00Z",
        }),
      }),
    );

    const noticed = wrapper.find("[data-noticed]");
    const [row] = noticed.findAll("[data-check]");
    expect(row?.attributes("data-check")).toBe("low_batteries");
    expect(row?.find("[data-waiting]").text()).toContain(
      "happiness.waiting.badge",
    );
    expect(row?.text()).toContain("happiness.waiting.found");
    expect(row?.text()).toContain("happiness.waiting.counts_from");
    expect(noticed.find("[data-gain]").exists()).toBe(false);
  });

  it("shows the one of a few that never counts alone, without a time", async () => {
    const wrapper = await mounted(
      happiness({
        low_batteries: check({ weight: 1, waiting: 1, counts_at: null }),
      }),
    );

    const row = wrapper.find('[data-noticed] [data-check="low_batteries"]');
    expect(row.find("[data-waiting]").text()).toContain(
      "happiness.waiting.alone_badge",
    );
    expect(row.text()).toContain("happiness.waiting.found");
    expect(row.text()).not.toContain("happiness.waiting.counts_from");
  });

  it("has no noticed card when there is nothing to notice", async () => {
    const wrapper = await mounted(happiness({ integration_missing: check() }));

    expect(wrapper.find("[data-noticed]").exists()).toBe(false);
  });
});

describe("the things a check found, by name", () => {
  const HOUR = 60 * 60 * 1000;
  const ago = (hours: number) =>
    new Date(Date.now() - hours * HOUR).toISOString();

  const device = (
    id: string,
    changes: Partial<HappinessFound> = {},
  ): HappinessFound => ({
    kind: "device",
    thing_id: id,
    counts: true,
    first_seen: ago(26.5),
    name: `Device ${id}`,
    area: "Hallway",
    integration: null,
    ...changes,
  });

  const OFFLINE = happiness({
    mesh_devices_offline: check({ state: "failed", credit: 0.94, gain: 1 }),
  });

  const mounted = async (
    home: SpookHappiness,
    found: Record<string, HappinessFound[]>,
    change: (stub: ReturnType<typeof homeAssistant>) => void = () => undefined,
  ) => {
    const stub = homeAssistant();
    stub.state.happiness = home;
    stub.state.found = found;
    change(stub);
    const { wrapper } = await mountPanel(stub.hass);
    return { wrapper, ...stub };
  };

  const texts = (row: DOMWrapper<Element>) =>
    row
      .findAll("[data-found-thing]")
      .map((thing) => thing.text().replace(/\s+/g, " "));

  it("names the devices, with their room and how long, in place of the button", async () => {
    const { wrapper } = await mounted(OFFLINE, {
      mesh_devices_offline: [
        device("motion"),
        device("plug", { area: null, first_seen: null }),
      ],
    });

    const row = wrapper.find(
      '[data-cheer] [data-check="mesh_devices_offline"]',
    );
    expect(texts(row)).toEqual([
      'Device motion · Hallway · <component.spook.config_panel.happiness.found.at_least {"duration":"26 hours"}>',
      "Device plug",
    ]);
    expect(row.find('[data-found-thing="motion"] a').attributes("href")).toBe(
      "/xray/device/motion?lens=problems",
    );
    expect(row.find("[data-way-page]").exists()).toBe(false);
  });

  it("names an integration with its reason, and leads straight to it", async () => {
    const { wrapper } = await mounted(
      happiness({
        integration_retrying: check({ state: "failed", weight: 1, gain: 1 }),
      }),
      {
        integration_retrying: [
          device("entry", {
            kind: "config_entry",
            name: "Bridge upstairs",
            area: null,
            integration: {
              domain: "hue",
              reason: "No route to <b>host</b>",
              error_reason_translation_domain: null,
              error_reason_translation_key: null,
              error_reason_translation_placeholders: null,
            },
          }),
        ],
      },
      ({ hass }) => {
        const localize = vi.mocked(hass.localize).getMockImplementation()!;
        vi.mocked(hass.localize).mockImplementation((key, values) =>
          key === "component.hue.title"
            ? "Philips Hue"
            : key.startsWith("component.hue.")
              ? ""
              : localize(key, values),
        );
      },
    );

    const row = wrapper.find(
      '[data-cheer] [data-check="integration_retrying"]',
    );
    expect(texts(row)).toEqual([
      "Philips Hue · Bridge upstairs · No route to <b>host</b>",
    ]);
    expect(row.find('[data-found-thing="entry"] a').attributes("href")).toBe(
      "/config/integrations/integration/hue",
    );
    expect(row.find("[data-way-page]").exists()).toBe(false);
  });

  it("keeps the button when nothing could be named", async () => {
    const { wrapper } = await mounted(
      OFFLINE,
      { mesh_devices_offline: [device("motion")] },
      ({ state }) => {
        state.refuseFound = { code: "unknown_command", message: "Nope" };
      },
    );

    const row = wrapper.find(
      '[data-cheer] [data-check="mesh_devices_offline"]',
    );
    expect(row.find("[data-found-things]").exists()).toBe(false);
    expect(row.find("[data-way-page]").exists()).toBe(true);
  });

  it("drops the names when they cannot be read again", async () => {
    const { wrapper, state, fireHappiness } = await mounted(OFFLINE, {
      mesh_devices_offline: [device("motion")],
    });
    const row = () =>
      wrapper.find('[data-cheer] [data-check="mesh_devices_offline"]');
    expect(texts(row())).toHaveLength(1);

    state.refuseFound = { code: "unknown_error", message: "Nope" };
    fireHappiness({ happiness: structuredClone(OFFLINE) });
    await flushPromises();

    // Another device can be behind it by now.
    expect(row().find("[data-found-things]").exists()).toBe(false);
    expect(row().find("[data-way-page]").exists()).toBe(true);
  });

  it("keeps up with a new name, which is no change of the happiness", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { wrapper, state } = await mounted(OFFLINE, {
      mesh_devices_offline: [device("motion")],
    });

    state.found = {
      mesh_devices_offline: [device("motion", { name: "Hallway sensor" })],
    };
    vi.advanceTimersByTime(TICK);
    await flushPromises();

    expect(
      wrapper.find('[data-cheer] [data-found-thing="motion"] a').text(),
    ).toBe("Hallway sensor");
  });

  it("names what does not count yet only where that is listed", async () => {
    const { wrapper } = await mounted(
      happiness({
        mesh_devices_offline: check({
          state: "failed",
          credit: 0.94,
          gain: 1,
          waiting: 1,
          counts_at: "2026-12-13T07:00:00Z",
        }),
      }),
      {
        mesh_devices_offline: [
          device("old"),
          device("new", { counts: false, area: null, first_seen: ago(2.5) }),
        ],
      },
    );

    expect(texts(wrapper.find("[data-cheer]"))).toHaveLength(1);
    expect(wrapper.find('[data-cheer] [data-found-thing="old"]').exists()).toBe(
      true,
    );
    expect(texts(wrapper.find("[data-noticed]"))).toEqual([
      'Device new · <component.spook.config_panel.happiness.found.at_least {"duration":"2 hours"}>',
    ]);
  });

  it("folds a long list, and not for a single one more", async () => {
    const devices = (count: number) =>
      Array.from({ length: count }, (_, index) => device(String(index)));
    const { wrapper } = await mounted(OFFLINE, {
      mesh_devices_offline: devices(7),
    });

    const row = wrapper.find(
      '[data-cheer] [data-check="mesh_devices_offline"]',
    );
    expect(texts(row)).toHaveLength(5);
    expect(row.find("[data-found-more]").text()).toBe(
      '<component.spook.config_panel.xray.list.more {"count":2}>',
    );
    await row.find("[data-found-more]").trigger("click");
    expect(texts(row)).toHaveLength(7);

    const { wrapper: six } = await mounted(OFFLINE, {
      mesh_devices_offline: devices(6),
    });
    expect(texts(six.find("[data-cheer]"))).toHaveLength(6);
    expect(six.find("[data-found-more]").exists()).toBe(false);
  });
});

describe("switching a check off", () => {
  const CONFIG = "component.spook.config_panel.happiness";

  /** A home without automatic backups, that also keeps retrying one. */
  const homeWith = (backup: Parameters<typeof check>[0]) =>
    happiness(
      {
        automatic_backup_on: check({
          lens: "recoverable",
          can_switch_off: true,
          ...backup,
        }),
        integration_retrying: check({
          state: "failed",
          weight: 1,
          gain: 1,
          can_switch_off: true,
        }),
        leaked_password: check({ lens: "secure", state: "failed", gain: 0 }),
        low_batteries: check({ can_switch_off: true, waiting: 1 }),
        mesh_devices_offline: check({ can_switch_off: true }),
      },
      { number: 80, total: 80, mood: "okay" },
    );
  const FAILING = homeWith({ state: "failed", credit: 0, gain: 12 });
  const SWITCHED_OFF = homeWith({ state: "off", credit: null });

  const mounted = async (home: SpookHappiness) => {
    const mock = homeAssistant();
    mock.state.happiness = home;
    return { ...mock, wrapper: (await mountPanel(mock.hass)).wrapper };
  };

  /** What was asked to be switched, in order. */
  const switchesOf = (callWS: { mock: { calls: unknown[][] } }) =>
    callWS.mock.calls
      .map(([message]) => message as { type: string; checks?: unknown })
      .filter(({ type }) => type === "spook/happiness/update")
      .map(({ checks }) => checks);

  it("is there for a check that fails and can be, next to its way", async () => {
    const { wrapper } = await mounted(FAILING);
    await wrapper.find("[data-cheer-all]").trigger("click");

    const lead = wrapper.find("[data-cheer] [data-lead]");
    expect(lead.find("[data-way-page]").exists()).toBe(true);
    // By the name of the check, and not by what it found.
    expect(lead.find('[data-switch="off"]').attributes("aria-label")).toBe(
      `<${CONFIG}.switch.off>: <${CONFIG}.checks.automatic_backup_on.name>`,
    );

    const hasSwitch = (key: string) =>
      wrapper.find(`[data-check="${key}"] [data-switch]`).exists();
    expect(hasSwitch("integration_retrying")).toBe(true);
    // It has an issue to ignore.
    expect(hasSwitch("leaked_password")).toBe(false);
    // What only waits costs nothing yet.
    expect(wrapper.find('[data-check="low_batteries"]').exists()).toBe(true);
    expect(hasSwitch("low_batteries")).toBe(false);

    await wrapper.find('[data-lens="reliable"]').trigger("click");
    await wrapper.find('[data-unfold="passing"]').trigger("click");
    const passing = wrapper.find('[data-check="mesh_devices_offline"]');
    expect(passing.exists()).toBe(true);
    expect(passing.find("[data-switch]").exists()).toBe(false);
  });

  it("is there next to the things a check found, which take the place of its way", async () => {
    const mock = homeAssistant();
    mock.state.happiness = happiness({
      mesh_devices_offline: check({
        state: "failed",
        gain: 3,
        can_switch_off: true,
      }),
    });
    mock.state.found = {
      mesh_devices_offline: [
        {
          kind: "device",
          thing_id: "plug",
          counts: true,
          first_seen: null,
          name: "Christmas plug",
          area: null,
          integration: null,
        },
      ],
    };
    const { wrapper } = await mountPanel(mock.hass);

    const lead = wrapper.find("[data-cheer] [data-lead]");
    expect(lead.find("[data-found-things]").exists()).toBe(true);
    expect(lead.find("[data-way]").exists()).toBe(false);
    expect(lead.find('[data-switch="off"]').exists()).toBe(true);
  });

  it("switches it off, and says where it went, with the way back", async () => {
    const { wrapper, callWS, fireHappiness } = await mounted(FAILING);

    await wrapper
      .find('[data-cheer] [data-lead] [data-switch="off"]')
      .trigger("click");
    // Another check leads by the time somebody presses Undo.
    fireHappiness({ happiness: SWITCHED_OFF });
    await flushPromises();
    expect(switchesOf(callWS)).toEqual([{ automatic_backup_on: false }]);

    const undo = await vi.waitFor(() => {
      const button = [...document.body.querySelectorAll("button")].find(
        (candidate) => candidate.textContent?.includes("repairs.undo"),
      );
      expect(button).toBeDefined();
      return button!;
    });
    expect(document.body.textContent).toContain(
      `<${CONFIG}.switch.switched_off {"check":"<${CONFIG}.checks.automatic_backup_on.name>"}>`,
    );
    undo.click();
    await flushPromises();

    expect(switchesOf(callWS)).toEqual([
      { automatic_backup_on: false },
      { automatic_backup_on: true },
    ]);
  });

  it("has the way back on where the check was left out", async () => {
    const { wrapper, callWS } = await mounted(SWITCHED_OFF);
    await wrapper.find('[data-lens="recoverable"]').trigger("click");

    const row = wrapper.find(
      '[data-group="left_out"] [data-check="automatic_backup_on"]',
    );
    expect(row.text()).toContain(`<${CONFIG}.states.off>`);
    await row.find('[data-switch="on"]').trigger("click");
    await flushPromises();

    expect(switchesOf(callWS)).toEqual([{ automatic_backup_on: true }]);
  });

  it("says so when Home Assistant refuses", async () => {
    const { wrapper, state } = await mounted(FAILING);
    state.refuseSwitch = { code: "cannot_switch", message: "No such check." };

    await wrapper
      .find('[data-cheer] [data-lead] [data-switch="off"]')
      .trigger("click");
    await flushPromises();

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("No such check."),
    );
    expect(document.body.textContent).toContain(`<${CONFIG}.switch.refused>`);
    expect(document.body.textContent).not.toContain(
      `${CONFIG}.switch.switched_off`,
    );
  });
});
