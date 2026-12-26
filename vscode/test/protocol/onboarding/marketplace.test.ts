import assert from "node:assert/strict";
import test from "node:test";

import {
  install,
  lookup,
} from "../../../src/protocol/onboarding/marketplace.ts";
import { homeassistant, marketplace, summary, version } from "./catalog.ts";

test("lookup only reads, install rechecks and pins the offered release", async () => {
  const { calls, request } = marketplace();
  const offer = await lookup(request, homeassistant, version);
  assert.deepEqual(offer, { id: "123", version: "v6.1.0", homeassistant });
  const reads = [
    { type: "marketplace/info" },
    { type: "marketplace/repositories/list", categories: ["integration"] },
    { type: "marketplace/repository/info", repository_id: "123" },
  ];
  assert.deepEqual(calls, reads);
  await install(request, offer);
  assert.deepEqual(calls, [
    ...reads,
    ...reads,
    {
      type: "marketplace/repository/install",
      repository: "123",
      version: "v6.1.0",
    },
  ]);
});

test("leave notices and ambiguous repositories to the Marketplace", async () => {
  const { calls, request, info, items } = marketplace();
  info.warning_accepted = false;
  assert.equal(await lookup(request, homeassistant, version), undefined);
  assert.deepEqual(calls, [{ type: "marketplace/info" }]);
  info.warning_accepted = true;
  items.push({ ...summary, id: "456", full_name: "another/spook" });
  assert.equal(await lookup(request, homeassistant, version), undefined);
});

test("only offer a compatible stable release from the default catalog", async () => {
  for (const change of [
    { id: "456" },
    { full_name: "fork/spook" },
    { domain: "other" },
    { category: "plugin" },
    { custom: true },
    { installed: true },
    { installed_version: "v6.0.0" },
    { status: "pending-restart" },
    { can_install: false },
    { homeassistant: "2027.1.0" },
    { beta: true },
    { selected_tag: "main" },
    { replaces_built_in: true },
    { version_or_commit: "commit" },
    { releases: [] },
    { ref: "main" },
    { available_version: "v6.2.0.beta1" },
    { available_version: "v6.0.0" },
  ]) {
    const { request, detail } = marketplace();
    Object.assign(detail, change);
    assert.equal(
      await lookup(request, homeassistant, version),
      undefined,
      JSON.stringify(change),
    );
  }
});

test("a concurrent installation voids the offer", async () => {
  const { calls, request, items } = marketplace();
  const offer = await lookup(request, homeassistant, version);
  assert.ok(offer);
  items[0].installed = true;
  await assert.rejects(install(request, offer), /listing changed/);
  assert.equal(calls.length, 5);
});

test("an unexpected install result never triggers another attempt", async () => {
  const { calls, request, responses } = marketplace();
  const offer = await lookup(request, homeassistant, version);
  assert.ok(offer);
  responses["marketplace/repository/install"] = {};
  await assert.rejects(install(request, offer), /confirm installation/);
  assert.equal(calls.length, 7);
});
