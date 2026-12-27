import assert from "node:assert/strict";
import test from "node:test";

import { detailHtml } from "../../../src/editor/diagnostics/detail.ts";
import { LogReport } from "../../../src/editor/diagnostics/log-report.ts";
import { originSection } from "../../../src/editor/diagnostics/origin-section.ts";
import { reportPage } from "../../../src/editor/diagnostics/report-page.ts";
import { integrations, placed } from "./fixtures.ts";

const known = await integrations();

const traceback = (type = "ValueError", file = "a.py") =>
  `Traceback (most recent call last):\n  File "${file}", line 1, in b\n${type}: no`;

function reportOn(more: object, home?: typeof known) {
  const [entry] = placed(
    [
      {
        level: "ERROR",
        message: ["It broke"],
        exception: traceback(),
        ...more,
      },
    ],
    home,
  );
  return new LogReport(entry, "2026.12.1");
}

const from = (logger: string, more: object = {}) =>
  reportOn({ name: logger, ...more }, known);

// What somebody reads, and the buttons there are.
function seen(report: LogReport) {
  const html = originSection(report, true);
  return {
    text: html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    buttons: [...html.matchAll(/data-action="(\w+)"/g)].map(([, name]) => name),
  };
}

test("a built-in integration says so, and never that it is at fault", () => {
  const { text, buttons } = seen(from("homeassistant.components.hue"));
  assert.equal(
    text,
    "Where it comes from This comes from Philips Hue, which is built into Home Assistant. That is where it broke. The cause can be somewhere else, like a device, a service or a library. Look for Existing Reports on github.com/home-assistant/core Write a New Report",
  );
  assert.deepEqual(buttons, ["search", "report"]);
});

test("a custom integration says so, with its version and where the button goes", () => {
  const { text, buttons } = seen(from("custom_components.foo"));
  assert.match(text, /This comes from Foo 1\.2\.3, a custom integration\./);
  assert.match(text, /Look for Existing Reports on github\.com\/someone\/foo /);
  assert.deepEqual(buttons, ["search", "report"]);
});

test("a custom copy has to be updated or removed first", () => {
  const { text, buttons } = seen(from("homeassistant.components.eufy"));
  assert.match(
    text,
    /You run a custom copy of Eufy, in place of the one that is built into Home Assistant\. Update or remove it first\./,
  );
  assert.match(text, /on github\.com\/someone\/eufy /);
  assert.deepEqual(buttons, ["search", "report"]);
});

test("Spook takes its own errors", () => {
  const { text } = seen(from("custom_components.spook.repairs"));
  assert.match(text, /This comes from Spook itself\./);
  assert.match(text, /on github\.com\/frenck\/spook /);
});

test("without a tracker there is a reason instead of a button", () => {
  const { text, buttons } = seen(from("custom_components.bar"));
  assert.match(
    text,
    /This integration does not say where to report a problem with it\./,
  );
  assert.deepEqual(buttons, []);
});

test("without being sure, the person chooses first", () => {
  const report = from("homeassistant.components.hue", {
    exception: traceback("ValueError", "/config/custom_components/foo/a.py"),
  });
  const before = seen(report);
  assert.match(
    before.text,
    /This may come from Foo or Philips Hue\. Spook is not sure\. Which one do you think it is\? Foo, a custom integration Philips Hue, built into Home Assistant$/,
  );
  assert.deepEqual(before.buttons, ["choose", "choose"]);

  report.choose("not in the list");
  assert.deepEqual(seen(report), before);

  report.choose("hue");
  const after = seen(report);
  assert.deepEqual(after.buttons, ["choose", "choose", "search", "report"]);
  assert.match(after.text, /on github\.com\/home-assistant\/core /);
  assert.match(
    originSection(report, true),
    /data-value="hue" aria-pressed="true"/,
  );
});

test("when nobody knows, there is only a report to copy", () => {
  const unknown = seen(from("asyncio"));
  assert.match(
    unknown.text,
    /Home Assistant does not say where this comes from\. Copy for a Report$/,
  );
  assert.deepEqual(unknown.buttons, ["clipboard"]);

  assert.deepEqual(seen(from("asyncio", { exception: "" })).buttons, []);
});

test("without a traceback there is nothing to report, only to look for", () => {
  const { text, buttons } = seen(
    from("custom_components.foo", { exception: "" }),
  );
  assert.match(text, /Look for Existing Reports on github\.com\/someone\/foo$/);
  assert.deepEqual(buttons, ["search"]);
});

test("a home that did not answer leads nowhere yet", () => {
  const { text, buttons } = seen(
    reportOn({ name: "homeassistant.components.hue" }),
  );
  assert.match(
    text,
    /did not say which integrations it has, .* Refresh to try again\.$/,
  );
  assert.deepEqual(buttons, []);
});

test("a button shows the whole address before it is used", () => {
  const issueTracker = "https://gitlab.com/someone/foo/-/issues";
  const foo = known.get("foo")!;
  const report = reportOn(
    { name: "custom_components.foo" },
    new Map([["foo", { ...foo, issueTracker }]]),
  );
  const title = `title="${issueTracker}"`;
  assert.ok(originSection(report, true).includes(title));
  assert.ok(reportPage(report.text, report.place!, 1).includes(title));
});

test("a warning says where it comes from, without anything to report", () => {
  const warning = { level: "WARNING", exception: "" };
  for (const logger of ["custom_components.foo", "custom_components.bar"]) {
    const { text, buttons } = seen(from(logger, warning));
    assert.match(text, /, a custom integration\. .* or a library\.$/);
    assert.deepEqual(buttons, []);
  }
  assert.deepEqual(seen(from("asyncio", warning)).buttons, []);

  // With a traceback it is a mistake somewhere.
  assert.deepEqual(
    seen(from("custom_components.foo", { level: "WARNING" })).buttons,
    ["search", "report"],
  );
});

test("something that did not answer gets a hint, and keeps its buttons", () => {
  const raises = (type: string) =>
    seen(from("custom_components.foo", { exception: traceback(type) }));
  const hint = /may not have answered\. Check that first\./;
  for (const type of ["TimeoutError", "aiohttp.ClientConnectorError"]) {
    assert.match(raises(type).text, hint);
    assert.deepEqual(raises(type).buttons, ["search", "report"]);
  }
  assert.doesNotMatch(raises("KeyError").text, hint);
});

test("what a home sends is text, and never a part of the page", () => {
  const evil = '"><script>alert(1)</script><a href="command:x">';
  const foo = known.get("foo")!;
  const report = reportOn(
    { name: "custom_components.foo", message: [evil], exception: evil },
    new Map([["foo", { ...foo, name: evil }]]),
  );
  const html = detailHtml({
    row: { type: "log", item: report.entry },
    version: 1,
    report,
  });
  assert.equal(html.split("<script").length, 2);
  assert.doesNotMatch(html, /<a |href="command/);
  assert.ok(html.includes("&lt;script&gt;alert(1)"));
});
