import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { documentedChecks, pageFeatures } from "../modules/page-features.ts";

const SPOOK = new URL("../../custom_components/spook/", import.meta.url);

test("every repair Spook has is one check", () => {
  const checks = documentedChecks(
    readFileSync(new URL("issues/documentation.py", SPOOK), "utf-8"),
  );

  // A repair is a module in a `repairs` folder, the way Spook finds them.
  const ectoplasms = new URL("ectoplasms/", SPOOK);
  const repairs = readdirSync(ectoplasms).flatMap((name) => {
    try {
      return readdirSync(new URL(`${name}/repairs/`, ectoplasms)).filter(
        (file) => file.endsWith(".py") && file !== "__init__.py",
      );
    } catch {
      return [];
    }
  });

  assert.ok(repairs.length > 0);
  assert.equal(checks.size, repairs.length);
});

test("a heading under Repairs is a check only where the integration links it", () => {
  const checks = new Set(["automation#unknown-referenced-entities"]);
  const body = [
    ["h2", { id: "repairs" }, "Repairs"],
    [
      "h3",
      { id: "unknown-referenced-entities" },
      "Unknown referenced entities",
    ],
    ["p", {}, "An automation uses an entity that no longer exists."],
    ["h3", { id: "unknown-source-entity" }, "Unknown source entity"],
  ] as never;

  const features = pageFeatures(body, "automation", checks);

  assert.equal(features.counts.repairs, 2);
  assert.equal(features.checks, 1);
  assert.deepEqual(
    features.repairs.map((repair) => repair.check),
    [true, false],
  );
  assert.equal(
    features.repairs[0].summary,
    "An automation uses an entity that no longer exists.",
  );
});

test("the panel's Repairs tab has no checks", () => {
  const body = [
    ["h2", { id: "repairs" }, "Repairs"],
    ["h3", { id: "findings" }, "Findings"],
    ["h3", { id: "things" }, "Things"],
    ["h3", { id: "checks" }, "Checks"],
  ] as never;

  assert.equal(pageFeatures(body, "panel", new Set()).checks, 0);
});

test("a heading inside a component still counts", () => {
  const checks = new Set(["icons#icon-files-spook-cannot-use"]);
  const body = [
    [
      "screenshot",
      { name: "icons" },
      ["h2", { id: "repairs" }, "Repairs"],
      [
        "h3",
        { id: "icon-files-spook-cannot-use" },
        "Icon files Spook cannot use",
      ],
    ],
  ] as never;

  const features = pageFeatures(body, "icons", checks);

  assert.equal(features.sections, 1);
  assert.equal(features.checks, 1);
});
