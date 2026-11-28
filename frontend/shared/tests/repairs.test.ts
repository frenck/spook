import { describe, expect, it } from "vitest";
import {
  fetchRepairsIssues,
  ignoreRepairsIssue,
  isSpookFinding,
  issueTitle,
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

  it("is false for an issue somebody made with repairs.create", () => {
    expect(
      isSpookFinding(
        issue({ issue_id: "user_1", translation_key: "user_issue" }),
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

  it("falls back to the issue's ID without a translation", () => {
    const hass = fakeHass({ localize: () => "" });

    expect(issueTitle(hass, issue())).toBe(
      "group_unknown_members_group.lights",
    );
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
