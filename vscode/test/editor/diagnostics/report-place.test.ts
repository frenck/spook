import assert from "node:assert/strict";
import test from "node:test";

import { reportPlace } from "../../../src/editor/diagnostics/report-place.ts";
import { integrations } from "./fixtures.ts";

const known = await integrations();

const about = (domain: string) => known.get(domain)!;
const tracker = (issueTracker?: string, domain = "foo") =>
  reportPlace({ ...about(domain), issueTracker }, "KeyError", "2026.12.1");
const fields = (address: string) =>
  Object.fromEntries(new URL(address).searchParams);

test("a built-in integration goes to Home Assistant, by its label", () => {
  const { name, existing, form } = reportPlace(
    about("hue"),
    "KeyError",
    "2026.12.1",
  )!;
  assert.equal(name, "github.com/home-assistant/core");
  assert.equal(
    existing,
    "https://github.com/home-assistant/core/issues?q=is%3Aissue+label%3A%22integration%3A+hue%22+KeyError",
  );
  assert.ok(
    form.startsWith("https://github.com/home-assistant/core/issues/new?"),
  );
  assert.deepEqual(fields(form), {
    template: "bug_report.yml",
    version: "2026.12.1",
    integration_name: "Philips Hue",
    integration_link: "https://www.home-assistant.io/integrations/hue",
  });
});

test("a name with an ampersand, a hash, a plus or an accent arrives whole", () => {
  const { form } = reportPlace(about("bang_olufsen"), undefined, undefined)!;
  assert.match(form, /&integration_name=Bang\+%26\+Olufsen\+%231\+%2B%C3%A9$/);
  assert.deepEqual(fields(form), {
    template: "bug_report.yml",
    integration_name: "Bang & Olufsen #1 +é",
  });
});

test("the documentation is where the manifest says, on the site of Home Assistant", () => {
  const link = (documentation?: string) =>
    fields(
      reportPlace({ ...about("hue"), documentation }, undefined, undefined)!
        .form,
    ).integration_link;
  // The name of this one is not in its address.
  const uhooair = "https://www.home-assistant.io/integrations/uhooair";
  assert.equal(link(uhooair), uhooair);
  assert.equal(link(), undefined);
});

test("Spook goes to its own repository", () => {
  const { name, existing, form } = tracker(undefined, "spook")!;
  assert.equal(name, "github.com/frenck/spook");
  assert.deepEqual(fields(existing), { q: "is:issue KeyError" });
  assert.deepEqual(fields(form), {
    template: "bug_report.yml",
    version: "1.2.3",
    homeassistant: "2026.12.1",
  });
});

test("a custom integration on GitHub goes to its own repository", () => {
  for (const address of [
    "https://github.com/someone/foo.bar",
    "https://github.com/someone/foo.bar/",
    "https://github.com/someone/foo.bar.git",
    "https://github.com/someone/foo.bar/issues",
    "https://github.com/someone/foo.bar/issues/new?title=a",
    "https://www.github.com/someone/foo.bar/issues#top",
  ])
    assert.deepEqual(
      tracker(address),
      {
        name: "github.com/someone/foo.bar",
        existing:
          "https://github.com/someone/foo.bar/issues?q=is%3Aissue+KeyError",
        form: "https://github.com/someone/foo.bar/issues/new/choose",
      },
      address,
    );
});

test("another tracker opens as it is, without a search", () => {
  for (const address of [
    "https://gitlab.com/someone/foo/-/issues",
    "https://github.com.example.org/someone/foo",
    "https://github.com/orgs/someone/discussions/1",
  ])
    assert.deepEqual(tracker(address), {
      name: new URL(address).hostname,
      existing: address,
      form: address,
    });
});

test("a tracker that cannot be trusted is no tracker", () => {
  for (const address of [
    undefined,
    "",
    "no address",
    "http://github.com/someone/foo/issues",
    "https://me:secret@github.com/someone/foo/issues",
    "https://github.com:8443/someone/foo/issues",
    "https://192.168.1.10/issues",
    "https://[::1]/issues",
    "https://localhost/issues",
    "https://homeassistant/issues",
    "command:workbench.action.terminal.new",
    "file:///etc/passwd",
  ])
    assert.equal(tracker(address), undefined, address);
});

test("a custom integration never leads to Home Assistant", () => {
  for (const address of [
    "https://github.com/home-assistant/core/issues",
    "https://github.com/Home-Assistant/core",
    "https://github.com/%68ome-assistant/core/issues",
    "https://github.com//home-assistant/core/issues",
    "https://github.com/home-assistant",
  ])
    for (const domain of ["foo", "eufy"])
      assert.equal(tracker(address, domain), undefined, address);
});
