import assert from "node:assert/strict";
import { test } from "node:test";

import { skippedAlternates } from "../modules/sitemap-languages.ts";

test("Chinese is the language the sitemap module skips", () => {
  const head = [
    '<link rel="canonical" href="https://spook.boo/automation">',
    '<link rel="alternate" hreflang="en" href="https://spook.boo/automation">',
    '<link rel="alternate" hreflang="nl" href="https://spook.boo/nl/automation">',
    '<link rel="alternate" hreflang="zh-Hans" href="https://spook.boo/zh-Hans/automation">',
    '<link rel="alternate" hreflang="pt-BR" href="https://spook.boo/pt-BR/automation">',
    '<link rel="alternate" hreflang="x-default" href="https://spook.boo/automation">',
    '<link rel="alternate" type="application/rss+xml" href="https://spook.boo/blog/feed.xml">',
  ].join("");

  assert.deepEqual(skippedAlternates(head), [
    { hreflang: "zh-Hans", href: "/zh-Hans/automation" },
  ]);
});

test("the order of the attributes does not matter", () => {
  assert.deepEqual(
    skippedAlternates(
      '<link href="https://spook.boo/zh-Hans" hreflang="zh-Hans" rel="alternate">',
    ),
    [{ hreflang: "zh-Hans", href: "/zh-Hans" }],
  );
});

test("a page without other languages has nothing to add", () => {
  assert.deepEqual(
    skippedAlternates('<link rel="icon" href="/favicon.ico">'),
    [],
  );
});
