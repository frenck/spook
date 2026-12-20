import assert from "node:assert/strict";
import test from "node:test";
import { activityRows } from "../../../src/connection/details/report.ts";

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
