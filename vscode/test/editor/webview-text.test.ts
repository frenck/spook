import assert from "node:assert/strict";
import test from "node:test";

import { previewPage } from "../../src/editor/dashboards/preview-page.ts";
import { page } from "../../src/editor/explore/inspection/page.ts";
import { initializeTranslations } from "../../src/i18n.ts";

test("webviews localize after activation and escape HTML attributes and embedded JS", () => {
  const messages: Record<string, string> = {
    Overview: "Overzicht",
    "Filter attributes": 'Filter "test" <tag>',
    "Dashboard preview": "Dashboardvoorbeeld",
    Watch: "</script><script>unexpected()",
    "Preview unavailable": "</script><script>unexpected()",
  };
  initializeTranslations("nl", {
    t: (key: string) => messages[key] ?? key,
  } as Parameters<typeof initializeTranslations>[1]);
  const id = "sensor.test";
  const html = page({
    home: "Mijn huis",
    title: "Overzicht",
    id,
    leaves: [{ kind: "entity", id, name: "Test", search: "", labels: [] }],
    device: false,
    folders: false,
    location: "",
  });
  assert.match(html, /aria-label="Filter &quot;test&quot; &lt;tag&gt;"/);
  assert.match(html, />Overzicht<\/button>/);
  const preview = previewPage();
  assert.match(preview, />Dashboardvoorbeeld<\/h1>/);
  for (const body of [html, preview]) {
    assert.match(body, /<html lang="nl">/);
    assert.doesNotMatch(body, /<script>unexpected/);
    assert.match(body, /\\u003c\/script>/);
  }
});
