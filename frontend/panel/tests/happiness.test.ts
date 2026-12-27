import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HomeAssistant } from "@spook/shared/hass";
import { describe, expect, it } from "vitest";
import {
  applying,
  checkStrings,
  cheerUp,
  counted,
  countsWhen,
  keptPercent,
  lastedFor,
  lensChecks,
  lensDocumentation,
  lensesOf,
  noticedChecks,
  waitingChecks,
  wayTo,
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
      "https://spook.boo/happiness?utm_source=spook&utm_medium=referral&utm_campaign=spook_integration#up-to-date",
    );
  });
});

describe("cheerUp", () => {
  it("lists what fails across the lenses, the biggest gain first", () => {
    const home = happiness({
      integration_retrying: check({ state: "failed", weight: 1, gain: 1 }),
      automatic_backup_works: check({
        lens: "recoverable",
        weight: 5,
        state: "failed",
        credit: 0,
        gain: 26,
      }),
      integration_missing: check(),
      restart_waiting: check({
        lens: "up_to_date",
        weight: 1,
        state: "failed",
        gain: 1,
      }),
      unused_blueprints: check({
        lens: "configuration",
        noticed: true,
        weight: 0,
        state: "failed",
      }),
    });

    expect(cheerUp(home).map(({ key }) => key)).toEqual([
      "automatic_backup_works",
      "integration_retrying",
      "restart_waiting",
    ]);
  });
});

describe("noticedChecks", () => {
  it("lists what the noticed checks found, and leaves out what is not sent", () => {
    const home = happiness({
      unused_blueprints: check({
        lens: "configuration",
        noticed: true,
        weight: 0,
        state: "failed",
      }),
    });

    expect(
      noticedChecks({ ...home, noticed: ["unused_blueprints", "gone"] }).map(
        ({ key }) => key,
      ),
    ).toEqual(["unused_blueprints"]);
  });
});

describe("wayTo", () => {
  it("leads from Spook's own rule to the rule and its issues", () => {
    expect(
      wayTo(
        "automation_unknown_entity_references",
        check({ spook_rule: true, lens: "configuration" }),
      ),
    ).toEqual({ kind: "rule", rule: "automation_unknown_entity_references" });
  });

  it("knows a page of Home Assistant for every other check", () => {
    const strings = JSON.parse(
      readFileSync(
        join(
          import.meta.dirname,
          "../../../custom_components/spook/translations/en.json",
        ),
        "utf8",
      ),
    ) as { config_panel: { happiness: { checks: Record<string, unknown> } } };

    // The test of the catalogue holds that these are exactly the checks
    // that are not Spook's own rules.
    for (const key of Object.keys(strings.config_panel.happiness.checks)) {
      expect(wayTo(key, check()), key).toMatchObject({
        kind: "home_assistant",
      });
    }
  });

  it("leads nowhere for a check this panel does not know", () => {
    expect(wayTo("something_newer", check())).toBeUndefined();
  });

  it("sends a reboot to Settings, where Home Assistant asks for it", () => {
    expect(wayTo("reboot_waiting", check())).toEqual({
      kind: "home_assistant",
      page: "settings",
      path: "/config/dashboard",
    });
  });

  it("sends the backups to the backups", () => {
    expect(wayTo("automatic_backup_works", check())).toEqual({
      kind: "home_assistant",
      page: "backups",
      path: "/config/backup/overview",
    });
  });
});

describe("waitingChecks", () => {
  it("lists the scored checks with findings that do not count yet, first to count first", () => {
    const home = happiness({
      low_batteries: check({ waiting: 2, counts_at: "2026-12-12T09:00:00Z" }),
      integration_retrying: check({
        waiting: 1,
        counts_at: "2026-12-12T07:00:00Z",
      }),
      mesh_devices_offline: check({ waiting: 0, counts_at: null }),
      // The one of a few that never counts alone: last.
      integration_setup_failed: check({ waiting: 1, counts_at: null }),
      // From a Spook that does not send it.
      integration_missing: check(),
    });

    expect(waitingChecks(home).map(({ key }) => key)).toEqual([
      "integration_retrying",
      "low_batteries",
      "integration_setup_failed",
    ]);
  });
});

describe("lastedFor", () => {
  const lasted = (since: string, language = "en") =>
    lastedFor(since, language, new Date("2026-12-12T12:00:00Z"));

  it("counts whole minutes, then hours for two days, then days", () => {
    expect(lasted("2026-12-12T11:30:00Z")).toBe("30 minutes");
    expect(lasted("2026-12-12T11:00:00Z")).toBe("1 hour");
    expect(lasted("2026-12-11T09:30:00Z")).toBe("26 hours");
    expect(lasted("2026-12-10T12:00:01Z")).toBe("47 hours");
    expect(lasted("2026-12-10T12:00:00Z")).toBe("2 days");
    expect(lasted("2026-12-08T13:00:00Z")).toBe("3 days");
  });

  it("says it in the language of the person", () => {
    expect(lasted("2026-12-09T12:00:00Z", "nl")).toBe("3 dagen");
  });

  it("says nothing about less than a minute, or a clock that is ahead", () => {
    expect(lasted("2026-12-12T11:59:30Z")).toBe("");
    expect(lasted("2026-12-12T13:00:00Z")).toBe("");
  });
});

describe("countsWhen", () => {
  const hass = {
    language: "en",
    locale: { language: "en", time_format: "24" },
    config: { time_zone: "Europe/Amsterdam" },
  } as unknown as HomeAssistant;
  const now = new Date("2026-12-11T15:00:00Z");
  const when = (at: string) => countsWhen(at, hass, now);

  it("writes today as a time, tomorrow by name, and further on by weekday", () => {
    expect(when("2026-12-11T20:00:00Z")).toBe("21:00");
    expect(when("2026-12-12T07:50:00Z")).toBe("tomorrow, 08:50");
    expect(when("2026-12-14T07:50:00Z")).toBe("Monday 08:50");
  });

  it("goes by the day of Home Assistant, not of the server", () => {
    // 23:30 UTC is already tomorrow in Amsterdam.
    expect(when("2026-12-11T23:30:00Z")).toBe("tomorrow, 00:30");
  });
});
