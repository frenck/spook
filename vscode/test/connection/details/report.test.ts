import assert from "node:assert/strict";
import test from "node:test";

import {
  activityRows,
  featureGroups,
} from "../../../src/connection/details/report.ts";
import { useDutch } from "../../dutch.ts";

test("activityRows lists confirmed subscription groups and leaves out unknown names", () => {
  const rows = activityRows({
    count: 9,
    p50: 12,
    p95: 40,
    failed: 0,
    timeouts: 0,
    pending: 0,
    subscriptions: 9,
    groups: [{ label: "Templates", count: 7 }],
    subscriptionGroups: [
      { label: "Triggers", count: 3 },
      { label: "Templates", count: 1 },
      { label: "private-name", count: 5 },
    ],
  });
  const find = (label: string) => rows.find((row) => row.label === label);

  assert.equal(find("Active subscriptions")?.description, "9");
  assert.equal(find("Active · Triggers")?.description, "3");
  assert.equal(find("Active · Templates")?.description, "1");
  assert.equal(find("Requests · Templates")?.description, "7");

  const text = JSON.stringify(rows);
  assert.equal(text.includes("private-name"), false);
});

const snapshot = {
  pending: 1,
  subscriptions: 2,
  count: 3,
  p50: 10,
  p95: 20,
  failed: 1,
  timeouts: 0,
  groups: [{ label: "Documents", count: 3 }],
  subscriptionGroups: [{ label: "Events", count: 2 }],
};

const invalidNumbers = [
  "private-name" as unknown as number,
  NaN,
  Infinity,
  -1,
  1.5,
  Number.MAX_SAFE_INTEGER + 1,
];

test("activity rows omit malformed counts and categories from the wrong list", () => {
  const invalid = invalidNumbers.concat(0);
  const rows = activityRows({
    ...snapshot,
    groups: [
      ...snapshot.groups,
      { label: "Events", count: 1 },
      { label: "Templates\nprivate-name", count: 1 },
      ...invalid.map((count) => ({
        label: "Templates",
        count,
      })),
    ],
    subscriptionGroups: [
      ...snapshot.subscriptionGroups,
      { label: "Documents", count: 1 },
      { label: "Triggers\nprivate-name", count: 1 },
      ...invalid.map((count) => ({
        label: "Triggers",
        count,
      })),
    ],
  });
  assert.deepEqual(rows, activityRows(snapshot));
});

test("activity rows never print malformed measurements as clipboard text", () => {
  for (const key of [
    "pending",
    "subscriptions",
    "count",
    "p50",
    "p95",
    "failed",
    "timeouts",
  ]) {
    for (const value of invalidNumbers) {
      const rows = activityRows({ ...snapshot, [key]: value });
      const text = rows
        .map(({ label, description }) => label + " · " + description)
        .join("\n");
      assert.equal(
        text.includes(String(value)),
        false,
        key + " leaked " + value,
      );
    }
  }
});

test("invalid category measurements fall back to the validated count", () => {
  const valid = {
    label: "Documents",
    count: 3,
    p50: 10,
    p95: 20,
    failed: 1,
    timeouts: 0,
  };
  for (const key of ["p50", "p95", "failed", "timeouts"]) {
    for (const value of invalidNumbers)
      assert.deepEqual(
        activityRows({ ...snapshot, groups: [{ ...valid, [key]: value }] }),
        activityRows(snapshot),
      );
  }
  for (const invalid of [{ p50: 21 }, { failed: 4 }, { timeouts: 2 }])
    assert.deepEqual(
      activityRows({ ...snapshot, groups: [{ ...valid, ...invalid }] }),
      activityRows(snapshot),
    );
});

test("what a home can look up reads in another language too", (context) => {
  useDutch(context);
  const asked = ["entity.why", "automation.why_not", "editor.dry_run"];
  assert.deepEqual(
    featureGroups(asked, true, true).map(({ description }) => description),
    [
      "waarom een entiteit veranderde, waarom een automatisering niet is uitgevoerd, wat een concept nu zou doen",
    ],
  );
});
