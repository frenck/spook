import assert from "node:assert/strict";
import test from "node:test";

import {
  type Address,
  confirmationAddress,
  endpoint,
  homeURL,
  plainLAN,
  studioHome,
} from "../../src/connection/home.ts";

test("construct the socket URL and reject unsafe public addresses", () => {
  assert.equal(
    endpoint("https://example.org/home/" as Address),
    "wss://example.org/home/api/websocket",
  );
  assert.equal(
    endpoint("http://127.0.0.1:8123" as Address),
    "ws://127.0.0.1:8123/api/websocket",
  );
  for (const address of [
    "http://example.org",
    "https://a:b@example.org",
    "file:///tmp",
    "http://localhost.example.org",
  ]) {
    assert.throws(() => endpoint(address as Address));
  }
});

test("plain HTTP stays on the network somebody is on", () => {
  for (const address of [
    "http://homeassistant:8123",
    "http://ha",
    "http://homeassistant.local",
    "http://192.168.1.10:8123",
    "http://homeassistant.lan:8123",
    "http://homeassistant.home",
    "http://homeassistant.internal",
    "http://homeassistant.home.arpa",
    // In a VPN, like Tailscale.
    "http://100.64.0.1:8123",
    "http://100.127.255.254:8123",
    "http://homeassistant.tail1234.ts.net:8123",
    "http://[fd7a:115c:a1e0::1]:8123",
    "http://[fe80::1]:8123",
  ]) {
    assert.equal(homeURL(address), new URL(address).href);
    // These are asked about first, unlike a loopback address.
    assert.ok(plainLAN(new URL(address)), address);
  }
  assert.ok(!plainLAN(new URL("http://localhost:8123")));
  assert.ok(!plainLAN(new URL("https://homeassistant:8123")));

  // A dot at the end makes a name absolute, so it leaves the network. Numbers
  // are addresses in disguise.
  for (const address of [
    "http://homeassistant.",
    "http://home.example",
    "http://1572395022",
    "http://0x5db8d70e",
    "http://[2001:db8::1]:8123",
    "http://[fd::1]:8123",
    "http://100.63.255.255:8123",
    "http://100.128.0.1:8123",
    "http://ts.net",
    "http://homeassistant.ts.net.example.org",
    "http://homeassistant.lan.",
    "http://homeassistant.arpa",
  ])
    assert.throws(() => homeURL(address), /Invalid/, address);
});

test("do not turn private ingress paths into connection endpoints", () => {
  for (const path of [
    "/api/hassio_ingress/private-value",
    "/proxy/api//hassio_ingress/private-value/",
    "/proxy/api%2Fhassio_ingress%2Fprivate-value",
    "/proxy/api%252Fhassio_ingress%252Fprivate-value",
    "/50%25/%252561pi%255Chassio%255fingress%252Fprivate-value",
    "/proxy/api%2525252fhassio_ingress/private-value",
    "/proxy/%61pi/hassio%5fingress/private-value",
    "/proxy/api/hassio_ingress/private-value?folder=/config",
  ])
    assert.throws(
      () => endpoint(("https://example.org" + path) as Address),
      (error: Error) => {
        assert.match(error.message, /ingress/);
        assert.doesNotMatch(error.message, /private-value/);
        return true;
      },
    );
  assert.equal(
    endpoint(
      "https://example.org/app%20prefix/api/hassio_ingress_demo" as Address,
    ),
    "wss://example.org/app%20prefix/api/hassio_ingress_demo/api/websocket",
  );
});

test("inspect nested escapes without changing valid reverse proxy paths", () => {
  for (const prefix of ["50%25", "app%2520prefix", "caf%C3%A9", "proxy%252Fha"])
    assert.equal(
      endpoint(("https://example.org/" + prefix) as Address),
      "wss://example.org/" + prefix + "/api/websocket",
    );
});

test("invalid addresses never escape in parser errors", () => {
  for (const address of [
    "https://[private-value",
    "https://example.org/priv%ZZ",
    "https://example.org/api%252525252Fhassio_ingress/private-value",
    "https://example.org/?",
    "https://example.org/#",
  ])
    assert.throws(() => endpoint(address as Address), {
      message: "Invalid Home Assistant address",
    });
});

test("confirmations distinguish proxy homes without showing old Ingress credentials", () => {
  for (const path of ["house", "cabin"]) {
    const home = "https://example.org/" + path + "/";
    assert.equal(confirmationAddress(home), home);
  }
  assert.equal(confirmationAddress(studioHome), "Studio Code Server");
  for (const home of [
    "https://example.org/api/hassio_ingress/private/",
    "https://example.org/api%252fhassio_ingress%252fprivate/",
    "private",
  ]) {
    assert.equal(confirmationAddress(home), "Invalid Home Assistant address");
  }
});
