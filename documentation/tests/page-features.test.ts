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

test("a section offers what it has entries for", () => {
  const body = [
    ["h2", { id: "actions" }, "Actions"],
    ["h3", { id: "set-level" }, "Set level"],
    ["h2", { id: "devices-entities" }, "Devices & entities"],
    ["p", {}, "Spook does not provide any new devices or entities."],
  ] as never;

  const features = pageFeatures(body, "light", new Set());

  assert.deepEqual(features.offers, ["actions"]);
  assert.deepEqual(features.counts, { actions: 1 });
});

test("a section that points to the pages of its entries offers, without a count", () => {
  // The Home Assistant page: its actions and entities are on pages of their own.
  const body = [
    ["h2", { id: "devices-entities" }, "Devices & entities"],
    [
      "p",
      {},
      "Those are documented on ",
      ["a", { href: "/devices-entities" }, "Devices & entities"],
      ".",
    ],
    ["h2", { id: "actions" }, "Actions"],
    [
      "p",
      {},
      "See ",
      ["a", { href: "/areas" }, "Areas management"],
      " and ",
      ["a", { href: "/floors" }, "Floors management"],
      ".",
    ],
    ["h2", { id: "repairs" }, "Repairs"],
    ["h3", { id: "empty-areas" }, "Empty areas"],
  ] as never;

  const features = pageFeatures(body, "homeassistant", new Set());

  assert.deepEqual([...features.offers].sort(), [
    "actions",
    "entities",
    "repairs",
  ]);
  assert.deepEqual(features.counts, { repairs: 1 });
});

test("a section with only prose, or links elsewhere, offers nothing", () => {
  const body = [
    ["h2", { id: "actions" }, "Actions"],
    ["p", {}, "Spook does not add any actions here."],
    ["h2", { id: "devices-entities" }, "Devices & entities"],
    [
      "p",
      {},
      "Read about ",
      ["a", { href: "#repairs" }, "its repairs"],
      " or the ",
      ["a", { href: "https://www.home-assistant.io" }, "Home Assistant"],
      " documentation, or ",
      ["a", { href: "//example.com/devices" }, "another site"],
      ".",
    ],
    ["h2", { id: "something-else" }, "Something else"],
    ["p", {}, ["a", { href: "/actions" }, "All actions"]],
  ] as never;

  const features = pageFeatures(body, "light", new Set());

  assert.deepEqual(features.offers, []);
  assert.deepEqual(features.counts, {});
});

test("a Repairs section that points to the page of its repairs offers too", () => {
  const body = [
    ["h2", { id: "repairs" }, "Repairs"],
    [
      "p",
      {},
      "The repairs are on ",
      ["a", { href: "/automation" }, "Automations"],
      ".",
    ],
  ] as never;

  const features = pageFeatures(body, "script", new Set());

  assert.deepEqual(features.offers, ["repairs"]);
  assert.deepEqual(features.counts, {});
  assert.deepEqual(features.repairs, []);
});
