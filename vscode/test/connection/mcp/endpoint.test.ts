import assert from "node:assert/strict";
import test from "node:test";

import type { Address } from "../../../src/connection/home.ts";
import {
  mcpAddress,
  mcpMinimum,
  mentionsEndpoint,
} from "../../../src/connection/mcp/endpoint.ts";

test("point at the MCP server of a home that meets the contract", () => {
  assert.deepEqual(
    mcpAddress("https://home.example.org" as Address, mcpMinimum),
    {
      url: "https://home.example.org/api/mcp",
    },
  );
  assert.deepEqual(
    mcpAddress("https://example.org/home/" as Address, "2027.1.0"),
    {
      url: "https://example.org/home/api/mcp",
    },
  );
  for (const home of [
    "http://localhost:8123",
    "http://127.0.0.1:8123/",
    "http://[::1]:8123",
  ])
    assert.ok("url" in mcpAddress(home as Address, mcpMinimum), home);
});

test("leave unreachable, plain and synthetic addresses alone", () => {
  const skipped = (home: string, version = mcpMinimum) =>
    "skipped" in mcpAddress(home as Address, version)
      ? mcpAddress(home as Address, version)
      : undefined;

  assert.deepEqual(skipped("not a url"), { skipped: "address" });
  assert.deepEqual(skipped("https://user:pass@example.org"), {
    skipped: "address",
  });
  assert.deepEqual(skipped("https://studio-code-server.invalid/"), {
    skipped: "synthetic",
  });
  assert.deepEqual(skipped("https://home.invalid"), { skipped: "synthetic" });
  for (const home of [
    "https://supervisor/core",
    "https://homeassistant:8123",
    "https://homeassistant.local.hass.io",
    "https://example.org/api/hassio_ingress/token/",
    "https://example.org/prefix/api/hassio_ingress/token/",
    "https://example.org/ha/api%2Fhassio%5Fingress/token/",
    "https://example.org/ha/api%252Fhassio%255Fingress%252Ftoken/",
  ])
    assert.deepEqual(skipped(home), { skipped: "internal" }, home);
  for (const home of [
    "http://supervisor/core",
    "http://homeassistant:8123",
    "http://homeassistant.local:8123",
    "http://192.168.1.10:8123",
    "http://example.org",
  ])
    assert.ok(skipped(home), home);
  assert.deepEqual(skipped("http://192.168.1.10:8123"), {
    skipped: "insecure",
  });
  assert.deepEqual(skipped("https://example.org", "2026.12.0"), {
    skipped: "outdated",
  });
  assert.deepEqual(skipped("https://example.org", "2026.12.1b0"), {
    skipped: "outdated",
  });
  assert.deepEqual(skipped("https://example.org", "nonsense"), {
    skipped: "outdated",
  });
});

test("take the address Spook is connected to when it goes there itself", () => {
  const where = (home: string, version = mcpMinimum) =>
    mcpAddress(home as Address, version, true);

  for (const home of [
    "http://192.168.1.10:8123/",
    "http://homeassistant:8123/",
    "http://homeassistant.local:8123/",
    "https://home.example.org/",
  ])
    assert.deepEqual(where(home), { url: home + "api/mcp" });

  assert.deepEqual(where("http://example.org"), { skipped: "address" });
  assert.deepEqual(where("https://home.invalid"), { skipped: "synthetic" });
  assert.deepEqual(where("http://192.168.1.10:8123", "2026.12.0"), {
    skipped: "outdated",
  });
});

test("recognize an endpoint that somebody added by hand", () => {
  const endpoint = "https://home.example.org/api/mcp";
  for (const text of [
    '{"servers":{"ha":{"type":"http","url":"https://home.example.org/api/mcp"}}}',
    '// comment\n{ "servers": { "ha": { "url": "https://home.example.org/api/mcp/", }, } }',
    '{"url":"https://HOME.example.org:443/api/mcp/spook"}',
  ])
    assert.ok(mentionsEndpoint(text, endpoint), text);

  for (const text of [
    "",
    '{"url":"https://home.example.org/api/mcpish"}',
    '{"url":"https://other.example.org/api/mcp"}',
    '{"url":"http://home.example.org/api/mcp"}',
    '{"url":"https://home.example.org/"}',
  ])
    assert.ok(!mentionsEndpoint(text, endpoint), text);
});

test("only active JSONC server URLs suppress discovery", () => {
  const endpoint = "https://home.example.org/api/mcp";
  for (const text of [
    `{"servers":{ // "home":{"url":"${endpoint}"}\n}}`,
    `{"servers":{/* "home":{"url":"${endpoint}"} */}}`,
    `{"servers":{"other":{"enabled":false,"url":"${endpoint}"}}}`,
    `{"servers":{"other":{"headers":{"url":"${endpoint}"}}}}`,
    `{"servers":{"other":{"type":"stdio","args":["${endpoint}"]}}}`,
  ])
    assert.equal(mentionsEndpoint(text, endpoint), false);
});
