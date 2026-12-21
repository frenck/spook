import assert from "node:assert/strict";
import test from "node:test";
import { detailHtml } from "../../../src/editor/diagnostics/detail.ts";

test("repair prose renders lists and inline code without trusting integration markup", () => {
  const html = detailHtml(
    {
      type: "repair",
      item: {
        key: "test",
        severity: "warning",
        domain: "lovelace",
        issueId: "<img src=x>",
        title: "Check `/local/`",
        description:
          "[Trace example](/config/script/edit/abc) **Public** files\n- `example.yaml`\n- </script><script>alert(1)</script>",
        fixable: false,
        ignored: true,
        link: "https://example.org/help",
      },
    },
    false,
    1,
  );
  assert.match(html, /<h1 dir="auto">Check <code>\/local\/<\/code>/);
  assert.ok(html.includes("<strong>Trace example</strong>"));
  assert.ok(!html.includes("/config/script"));
  assert.match(html, /<strong>Public<\/strong>/);
  assert.match(html, /<ul><li><code>example.yaml<\/code><\/li>/);
  assert.match(html, /&lt;img src=x&gt;/);
  assert.match(html, /data-action="learn"/);
  assert.doesNotMatch(html, /<img|<script>|example.org|data-action="yaml"/);
  assert.match(html, /default-src 'none'/);
});

test("multiline log messages and tracebacks remain literal and selectable", () => {
  const html = detailHtml(
    {
      type: "log",
      item: {
        key: "a",
        logger: "test.logger",
        level: "CRITICAL",
        count: 1,
        messages: ["first\n<iframe>"],
        exception: "<button>error</button>",
      },
    },
    true,
    2,
  );
  assert.match(html, /<h1 dir="auto">test.logger<\/h1>/);
  assert.match(html, /<pre>first\n&lt;iframe&gt;<\/pre>/);
  assert.match(html, /&lt;button&gt;error/);
  assert.match(html, /1 occurrence</);
  assert.doesNotMatch(html, /data-action="learn"/);
});
