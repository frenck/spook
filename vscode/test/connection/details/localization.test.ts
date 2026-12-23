import assert from "node:assert/strict";
import test from "node:test";
import type { l10n } from "vscode";
import { initializeTranslations } from "../../../src/i18n.ts";
import { inspectionStyles } from "../../../src/editor/explore/inspection/page-ui.ts";
import { inputPage } from "../../../src/editor/templates/input-page.ts";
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
  const welcome = welcomeHtml("nonce", "source", (name) => name, "desktop");
  assert.match(welcome, /base-uri 'none'/);
  assert.match(welcome, /form-action 'none'/);
  const remote = {
    name: "My home",
    home: "https://example.test/",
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

test("light high contrast shows only the light ghost", () => {
  const welcome = welcomeHtml("nonce", "source", (name) => name, "desktop");
  const dark = [
    ...welcome.matchAll(
      /body(?:\.vscode-reduce-motion)?:is\(([^{}]*?)\) \.dark/g,
    ),
  ];

  // VS Code puts both contrast classes on the page in a light contrast theme.
  assert.equal(dark.length, 3);
  for (const [, themes] of dark)
    assert.equal(
      themes,
      ".vscode-dark,.vscode-high-contrast:not(.vscode-high-contrast-light)",
    );
});

test("buttons and their state stay visible in high contrast", () => {
  const edge = "var(--vscode-contrastBorder,transparent)";
  const inputs = inputPage("House", "{{ 1 }}", true);
  assert.ok(inputs.includes("button{border:1px solid " + edge));

  assert.ok(inspectionStyles.includes("border-bottom:2px solid " + edge));
  assert.match(inspectionStyles, /aria-pressed=true\]\{[^}]*box-shadow:inset/);
  assert.match(inspectionStyles, /,:disabled\{[^}]*border-style:dashed/);
});
