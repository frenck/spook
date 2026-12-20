import assert from "node:assert/strict";
import { test } from "node:test";

import { outboundLink } from "../app/utils/outboundLink.ts";

const tags = "utm_source=spook&utm_medium=referral&utm_campaign=spook_website";

test("reader links carry the site referral exactly once", () => {
  for (const href of [
    "https://github.com/frenck/spook",
    "http://creativecommons.org/licenses/by/4.0/",
    "//community.home-assistant.io/t/spook/539588",
  ]) {
    assert.equal(outboundLink(href), href + "?" + tags);
    assert.equal(outboundLink(outboundLink(href)), outboundLink(href));
  }
});

test("existing parameters and fragments keep their exact spelling", () => {
  const form =
    "https://github.com/frenck/spook/issues/new?template=translation.yml&page=%2Fde%2F&title=A%20B~C";
  assert.equal(outboundLink(form + "#details"), form + "&" + tags + "#details");
  const docs = "https://developer.mozilla.org/docs/Web/API/Navigation_API";
  assert.equal(outboundLink(docs + "?"), docs + "?" + tags);
  assert.equal(outboundLink(docs + "?a=1&"), docs + "?a=1&" + tags);
  assert.equal(outboundLink(docs + "#a?b"), docs + "?" + tags + "#a?b");
});

test("leave local, attributed, sensitive and non-navigation URLs intact", () => {
  for (const href of [
    "/de/support",
    "#settings",
    "https://spook.boo/docs",
    "https://www.spook.boo/",
    "http://homeassistant.local:8123",
    "http://127.0.0.1:8123",
    "https://my.home-assistant.io/redirect/marketplace_repository/?owner=frenck",
    "homeassistant://navigate/config",
    "mailto:hello@example.org",
    "https://",
    "https://example.org/?UTM_content=original",
    "https://example.org/?access_token=secret",
    "https://example.org/?X-Amz-Signature=signed",
    "https://example.org/?sig=abc",
    "https://user:pass@example.org/",
    "https://example.org/oauth/authorize",
    "https://example.org/download/file",
    "https://example.org/spook.zip?v=1",
  ]) {
    assert.equal(outboundLink(href), href);
  }
});
