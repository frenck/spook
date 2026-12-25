import assert from "node:assert/strict";
import test from "node:test";

import {
  activityRows,
  featureGroups,
} from "../../../src/connection/details/report.ts";
import { useDutch } from "../../dutch.ts";

const measurements = { count: 3, p50: 10, p95: 20, failed: 1, timeouts: 0 };

test("activityRows lists confirmed subscription groups and leaves out unknown names", () => {
  const rows = activityRows({
    count: 9,
    p50: 12,
    p95: 40,
    failed: 0,
    timeouts: 0,
    pending: 0,
    subscriptions: 9,
    groups: [{ ...measurements, label: "Templates", count: 7 }],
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
  assert.equal(
    find("Requests · Templates")?.description,
    "7 requests · median 10 ms · p95 20 ms · 1 failed · 0 timed out",
  );

  const text = JSON.stringify(rows);
  assert.equal(text.includes("private-name"), false);
});

const snapshot = {
  ...measurements,
  pending: 1,
  subscriptions: 2,
  groups: [{ ...measurements, label: "Documents" }],
  subscriptionGroups: [{ label: "Events", count: 2 }],
};

test("activity rows leave out categories from the wrong list", () => {
  const rows = activityRows({
    ...snapshot,
    groups: [
      ...snapshot.groups,
      { ...measurements, label: "Events" },
      { ...measurements, label: "Templates\nprivate-name" },
    ],
    subscriptionGroups: [
      ...snapshot.subscriptionGroups,
      { label: "Documents", count: 1 },
      { label: "Triggers\nprivate-name", count: 1 },
    ],
  });
  assert.deepEqual(rows, activityRows(snapshot));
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
