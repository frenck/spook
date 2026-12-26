import { describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "../src/hass";
import {
  countBySeverity,
  fetchRepairsIssues,
  followRepairsIssues,
  ignoreRepairsIssue,
  integrationName,
  isSpookFinding,
  issueTitle,
  loadIssueTranslations,
  sortIssues,
  type RepairsIssue,
} from "../src/repairs";
import { fakeHass } from "./fake-hass";

const issue = (overrides: Partial<RepairsIssue> = {}): RepairsIssue => ({
  domain: "spook",
  issue_id: "group_unknown_members_group.lights",
  issue_domain: "group",
  severity: "warning",
  created: "2026-11-25T08:00:00+00:00",
  ignored: false,
  dismissed_version: null,
  is_fixable: false,
  learn_more_url: null,
  translation_key: "group_unknown_members",
  translation_placeholders: { group: "Lights" },
  ...overrides,
});

describe("isSpookFinding", () => {
  it("is true for what Spook raised", () => {
    expect(isSpookFinding(issue())).toBe(true);
  });

  it("is false for another integration's issue", () => {
    expect(isSpookFinding(issue({ domain: "hue" }))).toBe(false);
  });

  it.each(["user_issue", "user_issue_not_fixable"])(
    "is false for an issue somebody made with repairs.create (%s)",
    (translation_key) => {
      expect(
        isSpookFinding(issue({ issue_id: "user_1", translation_key })),
      ).toBe(false);
    },
  );

  it("is false for the note on top of the first findings", () => {
    expect(
      isSpookFinding(
        issue({ issue_id: "welcome", translation_key: "welcome" }),
      ),
    ).toBe(false);
  });
});

describe("issueTitle", () => {
  it("is the translated title, with the issue's placeholders", () => {
    const hass = fakeHass();

    expect(issueTitle(hass, issue())).toBe(
      "<component.spook.issues.group_unknown_members.title>",
    );
    expect(hass.localize).toHaveBeenCalledWith(
      "component.spook.issues.group_unknown_members.title",
      { group: "Lights" },
    );
  });

  it("falls back the way Home Assistant does, without a translation", () => {
    const hass = fakeHass({ localize: () => "" });

    expect(issueTitle(hass, issue())).toBe("spook: group_unknown_members");
    expect(issueTitle(hass, issue({ translation_key: null }))).toBe(
      "spook: group_unknown_members_group.lights",
    );
  });

  it("looks an issue without a translation key up by its ID", () => {
    const hass = fakeHass();

    issueTitle(
      hass,
      issue({
        domain: "hassio",
        issue_id: "unhealthy",
        translation_key: null,
        translation_placeholders: null,
      }),
    );

    expect(hass.localize).toHaveBeenCalledWith(
      "component.hassio.issues.unhealthy.title",
      {},
    );
  });
});

describe("integrationName", () => {
  it("is the integration's own name", () => {
    const hass = fakeHass({
      localize: (key: string) =>
        key === "component.hue.title" ? "Philips Hue" : "",
    });

    expect(integrationName(hass, issue({ domain: "hue" }))).toBe("Philips Hue");
  });

  it("is the domain before the names are loaded", () => {
    const hass = fakeHass({ localize: () => "" });

    expect(integrationName(hass, issue({ domain: "hue" }))).toBe("hue");
  });
});

describe("loadIssueTranslations", () => {
  it("loads the titles and names of the integrations asked for", async () => {
    const hass = fakeHass();

    await loadIssueTranslations(hass, ["spook", "hue"]);

    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("issues", [
      "spook",
      "hue",
    ]);
    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("title", [
      "spook",
      "hue",
    ]);
  });

  it("loads Spook's without a list", async () => {
    const hass = fakeHass();

    await loadIssueTranslations(hass);

    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("issues", "spook");
  });
});

describe("the commands", () => {
  it("lists the issues with core's own command", async () => {
    const hass = fakeHass({
      callWS: (async () => ({ issues: [issue()] })) as never,
    });

    expect(await fetchRepairsIssues(hass)).toEqual([issue()]);
  });

  it("ignores an issue by its domain and ID", async () => {
    const hass = fakeHass();

    await ignoreRepairsIssue(hass, issue(), true);

    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "repairs/ignore_issue",
      domain: "spook",
      issue_id: "group_unknown_members_group.lights",
      ignore: true,
    });
  });
});

describe("sortIssues", () => {
  it("puts the worst first, and the newest first within a severity", () => {
    const sorted = sortIssues([
      issue({ issue_id: "old", created: "2026-01-01T00:00:00+00:00" }),
      issue({ issue_id: "critical", severity: "critical" }),
      issue({ issue_id: "new", created: "2026-11-27T00:00:00+00:00" }),
      issue({ issue_id: "error", severity: "error" }),
    ]);

    expect(sorted.map((item) => item.issue_id)).toEqual([
      "critical",
      "error",
      "new",
      "old",
    ]);
  });
});

describe("countBySeverity", () => {
  it("counts open issues only", () => {
    expect(
      countBySeverity([
        issue(),
        issue({ severity: "error" }),
        issue({ ignored: true }),
      ]),
    ).toEqual({ critical: 0, error: 1, warning: 1 });
  });
});

/** A Home Assistant whose issue registry a test can change. */
const followed = (issues: RepairsIssue[] = [issue()]) => {
  const state = { issues, fail: false };
  let changed: (() => void) | undefined;
  let ready: (() => void) | undefined;
  const unsubscribe = vi.fn(async () => {});

  const hass = fakeHass({
    callWS: vi.fn(async () => {
      if (state.fail) {
        throw { code: "unknown_error", message: "Nope" };
      }
      return { issues: state.issues };
    }) as unknown as HomeAssistant["callWS"],
    connection: {
      ...fakeHass().connection,
      subscribeEvents: vi.fn(async (callback: () => void) => {
        changed = callback;
        return unsubscribe;
      }),
      addEventListener: vi.fn((_type: string, callback: () => void) => {
        ready = callback;
      }),
    },
  });

  return {
    hass,
    state,
    unsubscribe,
    change: () => changed?.(),
    reconnect: () => ready?.(),
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("followRepairsIssues", () => {
  it("hands out the list right away, and again on every change", async () => {
    const { hass, state, change } = followed();
    const onIssues = vi.fn();

    followRepairsIssues(() => hass, onIssues, vi.fn());
    await settle();
    expect(onIssues).toHaveBeenLastCalledWith([issue()]);

    state.issues = [];
    change();
    await settle();
    expect(onIssues).toHaveBeenLastCalledWith([]);
  });

  it("subscribes to the event every user may subscribe to", async () => {
    const { hass } = followed();

    followRepairsIssues(() => hass, vi.fn(), vi.fn());
    await settle();

    expect(hass.connection.subscribeEvents).toHaveBeenCalledWith(
      expect.any(Function),
      "repairs_issue_registry_updated",
    );
  });

  it("reads a burst of changes as one more read, not a pile", async () => {
    const { hass, change } = followed();

    followRepairsIssues(() => hass, vi.fn(), vi.fn());
    change();
    change();
    change();
    await settle();

    expect(hass.callWS).toHaveBeenCalledTimes(2);
  });

  it("reads again after a reconnect", async () => {
    const { hass, state, reconnect } = followed();
    const onIssues = vi.fn();

    followRepairsIssues(() => hass, onIssues, vi.fn());
    await settle();
    state.issues = [];
    reconnect();
    await settle();

    expect(onIssues).toHaveBeenLastCalledWith([]);
  });

  it("says when the list cannot be read", async () => {
    const { hass, state } = followed();
    state.fail = true;
    const onError = vi.fn();

    followRepairsIssues(() => hass, vi.fn(), onError);
    await settle();

    expect(onError).toHaveBeenCalledOnce();
  });

  it("hands out nothing after it stopped, and lets go of everything", async () => {
    const { hass, change, unsubscribe } = followed();
    const onIssues = vi.fn();

    const follower = followRepairsIssues(() => hass, onIssues, vi.fn());
    await settle();
    follower.stop();
    onIssues.mockClear();
    change();
    await settle();

    expect(onIssues).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(hass.connection.removeEventListener).toHaveBeenCalledWith(
      "ready",
      expect.any(Function),
    );
  });

  it("ends a subscription that only arrives after it stopped", async () => {
    const { hass, unsubscribe } = followed();

    const follower = followRepairsIssues(() => hass, vi.fn(), vi.fn());
    follower.stop();
    await settle();

    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
