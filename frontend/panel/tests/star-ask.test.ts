import type { HappinessMove } from "@spook/shared/websocket/happiness-list-moves";
import type { SpookStarAsk } from "@spook/shared/websocket/star-ask-get";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import {
  ASK_AFTER_FIRST_SEEN,
  ASK_AFTER_INSTALLED,
  shouldAskForStar,
  SPOOK_ON_GITHUB,
} from "../src/star-ask";
import { homeAssistant, mountPanel } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
});

const NOW = new Date("2026-12-03T12:00:00Z");
const ago = (milliseconds: number) =>
  new Date(NOW.getTime() - milliseconds).toISOString();

const ask = (overrides: Partial<SpookStarAsk> = {}): SpookStarAsk => ({
  first_seen: ago(ASK_AFTER_FIRST_SEEN),
  answered: false,
  installed: ago(0),
  ...overrides,
});

const move = (checks: HappinessMove["checks"]): HappinessMove => ({
  at: ago(0),
  started: false,
  number: 90,
  previous: 80,
  model_version: 1,
  previous_model_version: 1,
  checks,
});

/** Something that failed passes now. */
const FIX = move([
  { check: "integration_setup_failed", from: "failed", to: "passed" },
]);

describe("when Spook asks for a star", () => {
  it("asks once something got fixed", () => {
    expect(shouldAskForStar(ask(), [FIX], NOW)).toBe(true);
  });

  it("asks after a month installed, fixed or not", () => {
    expect(
      shouldAskForStar(ask({ installed: ago(ASK_AFTER_INSTALLED) }), [], NOW),
    ).toBe(true);
    expect(
      shouldAskForStar(
        ask({ installed: ago(ASK_AFTER_INSTALLED - 1) }),
        [],
        NOW,
      ),
    ).toBe(false);
  });

  it("does not count what only got worse, or only started to apply", () => {
    const moves = [
      move([{ check: "low_batteries", from: "passed", to: "failed" }]),
      move([
        { check: "low_batteries", from: "nothing_to_look_at", to: "passed" },
      ]),
      move([
        {
          check: "home_assistant_age",
          from: "failed",
          to: "failed",
          worse: false,
        },
      ]),
    ];

    expect(shouldAskForStar(ask(), moves, NOW)).toBe(false);
  });

  it("never asks on the first visit, or the days right after", () => {
    const fresh = ask({
      first_seen: ago(ASK_AFTER_FIRST_SEEN - 1),
      installed: ago(ASK_AFTER_INSTALLED * 12),
    });

    expect(shouldAskForStar(fresh, [FIX], NOW)).toBe(false);
  });

  it("never asks again once answered", () => {
    const answered = ask({
      answered: true,
      installed: ago(ASK_AFTER_INSTALLED * 12),
    });

    expect(shouldAskForStar(answered, [FIX], NOW)).toBe(false);
  });

  it("reads no time at all as no time passed", () => {
    expect(shouldAskForStar(ask({ first_seen: "nonsense" }), [FIX], NOW)).toBe(
      false,
    );
    expect(shouldAskForStar(ask({ installed: null }), [], NOW)).toBe(false);
  });
});

describe("the ask on the overview", () => {
  /** A user who has been around for a while, in a home Spook helped fix. */
  const provenHome = () => {
    const home = homeAssistant();
    home.state.starAsk = {
      first_seen: new Date(Date.now() - ASK_AFTER_FIRST_SEEN).toISOString(),
      answered: false,
      installed: new Date().toISOString(),
    };
    home.state.moves = [FIX];
    return home;
  };

  it("does not show on the first visit", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find("[data-star-ask]").exists()).toBe(false);
  });

  it("shows once Spook proved itself, with a link to GitHub", async () => {
    const { hass } = provenHome();

    const { wrapper } = await mountPanel(hass);

    const star = wrapper.find("[data-star-ask] [data-star]");
    expect(star.attributes("href")).toBe(SPOOK_ON_GITHUB);
    expect(star.attributes("target")).toBe("_blank");
  });

  it.each(["data-star", "data-no-thanks"])(
    "goes for good with %s",
    async (button) => {
      const { hass, state } = provenHome();
      const { wrapper } = await mountPanel(hass);

      await wrapper.find(`[data-star-ask] [${button}]`).trigger("click");
      await flushPromises();

      expect(wrapper.find("[data-star-ask]").exists()).toBe(false);
      expect(state.starAsk.answered).toBe(true);
      expect(hass.callWS).toHaveBeenCalledWith({
        type: "spook/star_ask/answer",
      });

      // Opened again, like on another device: Spook remembers.
      wrapper.unmount();
      const again = await mountPanel(hass);
      expect(again.wrapper.find("[data-star-ask]").exists()).toBe(false);
    },
  );

  it("goes for good with a middle click on the star, not a right click", async () => {
    const { hass, state } = provenHome();
    const { wrapper } = await mountPanel(hass);
    const star = wrapper.find("[data-star-ask] [data-star]");

    await star.trigger("auxclick", { button: 2 });
    await flushPromises();
    expect(wrapper.find("[data-star-ask]").exists()).toBe(true);

    await star.trigger("auxclick", { button: 1 });
    await flushPromises();
    expect(wrapper.find("[data-star-ask]").exists()).toBe(false);
    expect(state.starAsk.answered).toBe(true);
  });

  it("goes from the page even when Spook did not hear the answer", async () => {
    const { hass, state } = provenHome();
    state.refuseStarAnswer = { code: "not_loaded", message: "Not loaded" };
    const { wrapper } = await mountPanel(hass);

    await wrapper.find("[data-star-ask] [data-no-thanks]").trigger("click");
    await flushPromises();

    expect(wrapper.find("[data-star-ask]").exists()).toBe(false);
  });

  it("does not ask for the moves when the answer is no anyway", async () => {
    const { hass } = homeAssistant();

    await mountPanel(hass);

    expect(hass.callWS).toHaveBeenCalledWith({ type: "spook/star_ask/get" });
    expect(hass.callWS).not.toHaveBeenCalledWith({
      type: "spook/happiness/list_moves",
    });
  });
});
