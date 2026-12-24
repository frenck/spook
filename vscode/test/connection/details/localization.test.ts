import assert from "node:assert/strict";
import test from "node:test";
import type { l10n } from "vscode";
import { initializeTranslations } from "../../../src/i18n.ts";
import { styles } from "../../../src/pages/styles.ts";
import { scratchPage } from "../../../src/editor/scratchpad/page.ts";
import { welcomeHtml } from "../../../src/connection/welcome-html.ts";
import { detailsPage } from "../../../src/connection/details/page.ts";
import { connectionReport } from "../../../src/connection/details/report.ts";
import type { Remote } from "../../../src/connection/session.ts";

test("translated webviews keep messages out of scripts and preserve numeric stats", async () => {
  const labels: Record<string, string> = {
    "Testing…": '"><script>injected</script>',
    Nearby: '"><script>injected</script>',
    Requests: "リクエスト",
    "Recent requests": "最近のリクエスト",
    "{0} completed (up to 100)": "完了 {0} 件",
    Scripts: "スクリプト",
    open: "開く",
  };
  initializeTranslations("ja", {
    t: (key: string) => labels[key] ?? key,
  } as typeof l10n);
  const welcome = welcomeHtml("nonce", "desktop");
  assert.match(welcome, /base-uri 'none'/);
  assert.match(welcome, /form-action 'none'/);
  const remote = {
    name: "My home",
    home: "https://example.test/",
    address: "https://example.test/",
    client: {
      result: { capabilities: ["script.open"] },
      request: async () => ({}),
      activity: () => ({ count: 9, groups: [] }),
    },
  } as unknown as Remote;
  const details = detailsPage(
    remote,
    await connectionReport(remote),
    true,
    "1.0",
    true,
  );
  for (const html of [welcome, details]) {
    assert.match(html, /lang="ja"/);
    assert.ok(
      html.includes("&quot;&gt;&lt;script&gt;injected&lt;\/script&gt;"),
    );
    assert.ok(!html.includes("<script>injected"));
  }
  assert.ok(details.includes("<strong>9</strong>リクエスト"));
  assert.ok(details.includes("<dt>スクリプト</dt><dd>開く</dd>"));
});

test("buttons and their state stay visible in high contrast", () => {
  const edge = "var(--vscode-contrastBorder,transparent)";
  assert.ok(scratchPage("House").includes("border:1px solid " + edge));

  assert.match(styles, /\nbutton \{[^}]*border:1px solid [^;]*contrastBorder/);
  assert.ok(styles.includes("border-bottom:2px solid " + edge));
  assert.match(styles, /aria-pressed=true\] \{[^}]*box-shadow:inset/);
  assert.match(styles, /:disabled,[^{]*\{[^}]*border-style:dashed/);
});
