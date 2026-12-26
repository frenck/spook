import assert from "node:assert/strict";
import test from "node:test";

import { referral } from "../src/referral.ts";

const marketplace =
  "https://marketplace.visualstudio.com/items?itemName=frenck.spook&ssr=false";
const vscodeCampaign =
  "utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode";
const integrationCampaign =
  "utm_source=spook&utm_medium=referral&utm_campaign=spook_integration";

test("tags the marketplace listing and keeps its anchor", () => {
  assert.equal(referral(marketplace), `${marketplace}&${vscodeCampaign}`);
  assert.equal(
    referral(`${marketplace}#reviews`),
    `${marketplace}&${vscodeCampaign}#reviews`,
  );
});

test("leaves other marketplace queries alone", () => {
  const other =
    "https://marketplace.visualstudio.com/items?itemName=frenck.other&ssr=false";

  assert.equal(referral(other), other);
});

test("tags public Spook documentation with the VS Code campaign", () => {
  assert.equal(
    referral("https://spook.boo/"),
    `https://spook.boo/?${vscodeCampaign}`,
  );
  assert.equal(
    referral("https://spook.boo/docs/yaml/#setup"),
    `https://spook.boo/docs/yaml/?${vscodeCampaign}#setup`,
  );
});

test("tags public Home Assistant documentation with the VS Code campaign", () => {
  assert.equal(
    referral("https://www.home-assistant.io/docs/automation/"),
    `https://www.home-assistant.io/docs/automation/?${vscodeCampaign}`,
  );
});

test("retags Spook integration links from the integration campaign", () => {
  const link = `https://www.home-assistant.io/integrations/spook/?${integrationCampaign}`;

  assert.equal(
    referral(link),
    `https://www.home-assistant.io/integrations/spook/?${vscodeCampaign}`,
  );
  assert.equal(
    referral(`${link}#config`),
    `https://www.home-assistant.io/integrations/spook/?${vscodeCampaign}#config`,
  );
});

test("keeps other queries intact instead of adding a campaign", () => {
  const signed = "https://spook.boo/docs/yaml/?token=abc123";
  const mixed = `https://spook.boo/docs/yaml/?${integrationCampaign}&lang=nl`;

  assert.equal(referral(signed), signed);
  assert.equal(referral(mixed), mixed);
});

test("does not touch a link that already carries the VS Code campaign", () => {
  const tagged = `https://spook.boo/docs/yaml/?${vscodeCampaign}`;

  assert.equal(referral(tagged), tagged);
});

test("ignores a fragment that is not a plain anchor", () => {
  const withQuery = "https://spook.boo/docs/#a?b=c";
  const bare = "https://spook.boo/docs/#";

  assert.equal(referral(withQuery), withQuery);
  assert.equal(referral(bare), bare);
});

test("is idempotent across every kind of link", () => {
  const links = [
    marketplace,
    "https://spook.boo/docs/yaml/#setup",
    `https://www.home-assistant.io/integrations/spook/?${integrationCampaign}#config`,
    "https://spook.boo/docs/yaml/?token=abc123",
    "https://spook.boo/api/status",
  ];

  for (const link of links) {
    const once = referral(link);

    assert.equal(referral(once), once, link);
  }
});

test("does not tag private destinations", () => {
  const privatePaths = [
    "https://spook.boo/api/status",
    "https://spook.boo/auth/callback",
    "https://spook.boo/oauth2/token",
    "https://spook.boo/login",
    "https://spook.boo/downloads/spook.zip",
    "https://spook.boo/docs/../api",
    "https://spook.boo/docs/./",
  ];

  for (const link of privatePaths) {
    assert.equal(referral(link), link);
  }
});

test("matches private segments only as whole path segments", () => {
  assert.equal(
    referral("https://spook.boo/apis/"),
    `https://spook.boo/apis/?${vscodeCampaign}`,
  );
});

test("does not tag links outside the allowed origins", () => {
  const foreign = [
    "http://spook.boo/docs/",
    "https://spook.boo.example.com/",
    "https://spook.boo@example.com/",
    "https://sub.spook.boo/docs/",
    "https://example.com/spook.boo/",
    "https://home-assistant.io/docs/",
    "https://www.home-assistant.io/community/",
    "https://www.home-assistant.io/",
  ];

  for (const link of foreign) {
    assert.equal(referral(link), link);
  }
});

test("does not tag paths with characters outside the allowed set", () => {
  const encoded = "https://spook.boo/docs/a%20b/";

  assert.equal(referral(encoded), encoded);
});

test("full Home Assistant release changelogs carry the editor campaign", () => {
  const link = "https://www.home-assistant.io/changelogs/core-2025.11";
  assert.equal(referral(link), link + "?" + vscodeCampaign);
});
