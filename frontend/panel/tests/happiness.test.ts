import { describe, expect, it } from "vitest";
import {
  checkStrings,
  counted,
  keptPercent,
  lensChecks,
  lensDocumentation,
  lensesOf,
  applying,
} from "../src/happiness";
import { check, happiness } from "./home-assistant";

describe("lensChecks", () => {
  it("puts the biggest gain first, then the heaviest, then catalogue order", () => {
    const home = happiness({
      integration_retrying: check({ state: "failed", weight: 1, gain: 1 }),
      integration_setup_failed: check({ state: "failed", credit: 0, gain: 3 }),
      integration_missing: check({ state: "failed", credit: 0, gain: 3 }),
      low_batteries: check({ state: "failed", weight: 1, gain: 0 }),
      mesh_devices_offline: check({ state: "failed", gain: 0 }),
    });

    expect(lensChecks(home, "reliable").failing.map(({ key }) => key)).toEqual([
      "integration_setup_failed",
      "integration_missing",
      "integration_retrying",
      "mesh_devices_offline",
      "low_batteries",
    ]);
  });

  it("groups by state, and leaves out other lenses and noticed checks", () => {
    const home = happiness({
      integration_setup_failed: check({ state: "failed", credit: 0, gain: 3 }),
      integration_missing: check(),
      integration_needs_reauth: check({ state: "off", credit: null }),
      repairs_from_integrations: check({
        state: "ignored",
        credit: null,
        findings_ignored: 2,
      }),
      mesh_devices_offline: check({ state: "could_not_look", credit: null }),
      low_batteries: check({ state: "nothing_to_look_at", credit: null }),
      restart_waiting: check({ lens: "up_to_date", state: "failed" }),
      unused_blueprints: check({
        lens: "reliable",
        noticed: true,
        weight: 0,
        state: "failed",
      }),
    });

    const groups = lensChecks(home, "reliable");

    expect(groups.failing.map(({ key }) => key)).toEqual([
      "integration_setup_failed",
    ]);
    expect(groups.passing.map(({ key }) => key)).toEqual([
      "integration_missing",
    ]);
    expect(groups.leftOut.map(({ key }) => key)).toEqual([
      "integration_needs_reauth",
      "repairs_from_integrations",
      "mesh_devices_offline",
    ]);
    expect(groups.notApplying.map(({ key }) => key)).toEqual(["low_batteries"]);
  });
});

describe("lensesOf", () => {
  it("keeps the model's order, and a lens it does not know comes last", () => {
    const home = happiness({});
    const lenses = { ...home.lenses };
    // A newer Spook, with a lens of its own in front.
    const sent = {
      local: lenses.system,
      ...lenses,
    } as typeof lenses;

    expect(lensesOf({ ...home, lenses: sent })).toEqual([
      "configuration",
      "reliable",
      "up_to_date",
      "recoverable",
      "secure",
      "system",
      "local",
    ]);
  });
});

describe("checkStrings", () => {
  it("names Spook's rules by the Rules page, the rest by their own", () => {
    expect(
      checkStrings(
        "automation_unknown_entity_references",
        check({ spook_rule: true, lens: "configuration" }),
      ),
    ).toBe("rules.automation_unknown_entity_references");
    expect(checkStrings("low_disk_space", check())).toBe(
      "happiness.checks.low_disk_space",
    );
  });
});

describe("keptPercent", () => {
  it("is only there for a failing check that kept something", () => {
    expect(keptPercent(check({ state: "failed", credit: 0.7 }))).toBe(70);
    expect(keptPercent(check({ state: "failed", credit: 0 }))).toBeUndefined();
    expect(keptPercent(check())).toBeUndefined();
  });
});

describe("counted and applying", () => {
  it("count what made the number, and every check that applies", () => {
    const counts = {
      checks_passed: 80,
      checks_failed: 3,
      checks_off: 2,
      checks_ignored: 1,
      checks_could_not_look: 4,
      checks_nothing_to_look_at: 5,
      findings_ignored: 7,
    };

    expect(counted(counts)).toBe(83);
    expect(applying(counts)).toBe(90);
  });
});

describe("lensDocumentation", () => {
  it("links each lens to its heading on the website", () => {
    expect(lensDocumentation("up_to_date")).toBe(
      "https://spook.boo/happiness#up-to-date",
    );
  });
});
