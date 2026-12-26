import assert from "node:assert/strict";
import test from "node:test";

import { interactions } from "../../../../src/editor/explore/inspection/page-ui.ts";

test("refreshing device details restores Used in without moving keyboard focus", () => {
  let state: unknown;
  let focus = 0;
  const messages: unknown[] = [];
  function load() {
    const sections = new Map(
      ["overview", "usage"].map((id) => [id, { hidden: id === "usage" }]),
    );
    const tabs = Array.from(sections.keys(), (id) => ({
      id: id + "-tab",
      getAttribute: () => id,
      setAttribute() {},
      focus() {
        focus++;
      },
      onclick() {},
    }));
    new Function("vscode", "window", "document", interactions())(
      {
        getState: () => state,
        setState: (value: unknown) => {
          state = value;
        },
        postMessage(value: unknown) {
          messages.push(value);
        },
      },
      { addEventListener() {} },
      {
        addEventListener() {},
        getElementById: (id: string) => sections.get(id),
        querySelectorAll: (s: string) => (s === "[role=tab]" ? tabs : []),
      },
    );
    return { tabs, sections };
  }
  load().tabs[1].onclick();
  const refreshed = load();
  assert.equal(refreshed.sections.get("usage")?.hidden, false);
  assert.equal(refreshed.sections.get("overview")?.hidden, true);
  assert.equal(focus, 1);
  refreshed.tabs[0].onclick();
  assert.deepEqual(messages, [
    "ready",
    "usage-tab",
    "ready-usage",
    "overview-tab",
  ]);
});
