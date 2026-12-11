import type { RepairsIssue } from "@spook/shared/repairs";
import type { HappinessThing } from "@spook/shared/websocket/happiness-list-things";
import type { SpookIssueOwner } from "@spook/shared/websocket/issues-owners";
import { describe, expect, it } from "vitest";
import {
  checksByIssue,
  groupFindings,
  isUrgent,
  issuesGain,
  opensAtFirst,
  ownerKey,
  thingsByOwner,
  viewOf,
  type GroupHelpers,
} from "../src/findings";
import { check, happiness, issue } from "./home-assistant";

const ENTITIES = "automation_unknown_entity_references";
const ICONS = "automation_unknown_icons";

const finding = (
  issueId: string,
  overrides: Partial<RepairsIssue> = {},
): RepairsIssue => issue({ issue_id: issueId, ...overrides });

/** Groups with these owners, by issue ID, and these names. */
const helpers = (
  owners: Record<string, SpookIssueOwner>,
  {
    gains = {},
    names = {},
  }: { gains?: Record<string, number>; names?: Record<string, string> } = {},
): GroupHelpers => ({
  ownerOf: (found) => owners[found.issue_id],
  gainOf: (owner) => gains[owner.thing_id] ?? 0,
  nameOf: (owner) => names[owner.thing_id] ?? owner.thing_id,
  language: "en",
});

const automation = (id: string): SpookIssueOwner => ({
  kind: "entity",
  thing_id: `automation.${id}`,
});

describe("the view", () => {
  it("is by thing, unless the address names another", () => {
    expect(viewOf(undefined)).toBe("thing");
    expect(viewOf("urgent")).toBe("urgent");
    expect(viewOf("room")).toBe("room");
    expect(viewOf("area")).toBe("thing");
    expect(viewOf(["urgent"])).toBe("thing");
  });
});

describe("what needs somebody soon", () => {
  it("is an error or worse, never a warning", () => {
    expect(isUrgent("critical")).toBe(true);
    expect(isUrgent("error")).toBe(true);
    expect(isUrgent("warning")).toBe(false);
  });
});

describe("grouping the findings", () => {
  it("puts the findings about one thing together, and the rest across the home", () => {
    const groups = groupFindings(
      [finding("one"), finding("two"), finding("three"), finding("loose")],
      helpers({
        one: automation("hall"),
        two: automation("hall"),
        three: automation("door"),
      }),
    );

    expect(
      groups.map((group) => [
        group.key,
        group.issues.map((found) => found.issue_id),
      ]),
    ).toEqual([
      ["entity|automation.hall", ["one", "two"]],
      ["entity|automation.door", ["three"]],
      ["", ["loose"]],
    ]);
    expect(groups[2]!.owner).toBeUndefined();
  });

  it("orders the worst first, then the gain, the count and the name", () => {
    const groups = groupFindings(
      [
        finding("a1"),
        finding("b1"),
        finding("c1"),
        finding("c2"),
        finding("d1"),
        finding("e1", { severity: "error" }),
      ],
      helpers(
        {
          a1: automation("a"),
          b1: automation("b"),
          c1: automation("c"),
          c2: automation("c"),
          d1: automation("d"),
          e1: automation("e"),
        },
        {
          gains: { "automation.d": 2 },
          names: { "automation.a": "Zebra", "automation.b": "Aardvark" },
        },
      ),
    );

    expect(groups.map((group) => group.owner?.thing_id)).toEqual([
      // An error, before anything with a bigger gain.
      "automation.e",
      // The biggest gain.
      "automation.d",
      // The most findings.
      "automation.c",
      // By name, not by ID.
      "automation.b",
      "automation.a",
    ]);
    expect(groups[0]!.worst).toBe("error");
  });

  it("sorts across the home by how bad it is, and last among its equals", () => {
    const groups = groupFindings(
      [
        finding("loose", { severity: "critical" }),
        finding("hall", { severity: "critical" }),
        finding("door"),
      ],
      helpers({ hall: automation("hall"), door: automation("door") }),
    );

    expect(groups.map((group) => group.key)).toEqual([
      "entity|automation.hall",
      "",
      "entity|automation.door",
    ]);
  });

  it("lists the worst finding of a thing first, then the newest", () => {
    const [group] = groupFindings(
      [
        finding("old", { created: "2026-11-01T08:00:00+00:00" }),
        finding("new", { created: "2026-12-01T08:00:00+00:00" }),
        finding("bad", {
          severity: "error",
          created: "2026-10-01T08:00:00+00:00",
        }),
      ],
      helpers({
        old: automation("hall"),
        new: automation("hall"),
        bad: automation("hall"),
      }),
    );

    expect(group!.issues.map((found) => found.issue_id)).toEqual([
      "bad",
      "new",
      "old",
    ]);
  });
});

describe("what shows right away", () => {
  const warnings = (count: number) =>
    Array.from({ length: count }, (_, index) => finding(`w${index}`));

  it("shows one finding, and folds more away", () => {
    expect(opensAtFirst({ issues: warnings(1), worst: "warning" })).toBe(true);
    expect(opensAtFirst({ issues: warnings(3), worst: "warning" })).toBe(false);
  });

  it("opens more when one needs somebody soon", () => {
    expect(opensAtFirst({ issues: warnings(3), worst: "error" })).toBe(true);
  });

  it("opens the one the page came back to", () => {
    expect(
      opensAtFirst(
        { issues: warnings(3), worst: "warning" },
        (found) => found.issue_id === "w2",
      ),
    ).toBe(true);
  });
});

describe("the happiness of a thing", () => {
  const thing = (thingId: string, checks: HappinessThing["checks"]) => ({
    kind: "entity",
    thing_id: thingId,
    checks,
  });
  const HALL = thing("automation.hall", [
    { check: ENTITIES, issue_ids: ["one"], things: 1, findings: [] },
    { check: ICONS, issue_ids: ["two"], things: 1, findings: [] },
  ]);
  const HOME = happiness({
    [ENTITIES]: check({ spook_rule: true, state: "failed", gain: 3 }),
    [ICONS]: check({ spook_rule: true, state: "failed", gain: 1 }),
  });

  it("finds a thing by its owner", () => {
    expect(thingsByOwner([HALL]).get(ownerKey(automation("hall")))).toBe(HALL);
  });

  it("finds the checks that filed an issue", () => {
    expect(checksByIssue([HALL]).get("two")).toEqual([HALL.checks[1]]);
    expect(checksByIssue([HALL]).get("gone")).toBeUndefined();
  });

  it("finds no findings for an issue when its check filed more on the thing", () => {
    // The findings of both issues come together: neither line can tell
    // which are its own.
    const twice = thing("automation.hall", [
      {
        check: ENTITIES,
        issue_ids: ["one", "two"],
        things: 1,
        findings: [
          {
            finding: "light.hall",
            renamed_to: null,
            renamed_at: null,
            removed_at: null,
          },
        ],
      },
    ]);

    expect(checksByIssue([twice]).get("one")).toBeUndefined();
    expect(checksByIssue([twice]).get("two")).toBeUndefined();
    expect(issuesGain(twice, [{ issue_id: "one" }], HOME)).toBe(3);
  });

  it("adds up the gains of the issues shown only", () => {
    expect(
      issuesGain(HALL, [{ issue_id: "one" }, { issue_id: "two" }], HOME),
    ).toBe(4);
    expect(issuesGain(HALL, [{ issue_id: "two" }], HOME)).toBe(1);
  });

  it("adds nothing for a check that more things fail, or without a word", () => {
    const shared = thing("automation.hall", [
      { check: ENTITIES, issue_ids: ["one"], things: 2, findings: [] },
    ]);

    expect(issuesGain(shared, [{ issue_id: "one" }], HOME)).toBe(0);
    expect(issuesGain(undefined, [{ issue_id: "one" }], HOME)).toBe(0);
    expect(issuesGain(HALL, [{ issue_id: "one" }], null)).toBe(0);
  });
});
