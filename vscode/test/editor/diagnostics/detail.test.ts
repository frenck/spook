import assert from "node:assert/strict";
import test from "node:test";

import { detailHtml } from "../../../src/editor/diagnostics/detail.ts";
import type { RepairStep } from "../../../src/editor/diagnostics/repair-flow.ts";
import { pageScript } from "../page-script.ts";

test("repair prose renders lists and inline code without trusting integration markup", () => {
  const html = detailHtml({
    row: {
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
    version: 1,
  });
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
  const html = detailHtml({
    row: {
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
    version: 2,
    canOpenYaml: true,
  });
  assert.match(html, /<h1 dir="auto">test.logger<\/h1>/);
  assert.match(html, /<pre>first\n&lt;iframe&gt;<\/pre>/);
  assert.match(html, /&lt;button&gt;error/);
  assert.match(html, /1 occurrence</);
  assert.doesNotMatch(html, /data-action="learn"/);
});

test("a repair goes on where somebody was, without taking the focus from elsewhere", () => {
  const item = {
    key: "test",
    severity: "warning" as const,
    domain: "hall",
    issueId: "lamp",
    title: "Lamp",
    fixable: true,
    ignored: false,
  };
  function focused(flow: RepairStep, answered: boolean, inFront: boolean) {
    const html = detailHtml({
      row: { type: "repair", item },
      version: 1,
      step: flow,
      answered,
    });
    const went: string[] = [];
    let later: (() => void) | undefined;
    new Function(
      "acquireVsCodeApi",
      "document",
      "addEventListener",
      pageScript(html),
    )(
      () => ({}),
      {
        hasFocus: () => inFront,
        querySelectorAll: () => [],
        querySelector: (selector: string) => ({
          focus: () => went.push(selector),
        }),
      },
      (_: string, listener: () => void) => (later = listener),
    );
    if (!inFront) {
      assert.deepEqual(went, []);
      later?.();
    }
    return went;
  }
  const step = { title: "Pick a lamp", submit: "Next" };
  assert.deepEqual(focused(step, true, true), [".flow"]);
  assert.deepEqual(focused(step, true, false), [".flow"]);
  assert.deepEqual(focused({ finished: true }, true, true), [".flow"]);
  // Cancelled, so back to where it started.
  assert.deepEqual(focused({}, true, true), ["[data-action=repair]"]);
  // Opening a repair leaves the focus at the top.
  assert.deepEqual(focused(step, false, true), []);
});
