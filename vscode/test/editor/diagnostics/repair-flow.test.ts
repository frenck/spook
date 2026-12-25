import assert from "node:assert/strict";
import test from "node:test";

import type { Address } from "../../../src/connection/home.ts";
import { detailHtml } from "../../../src/editor/diagnostics/detail.ts";
import { parseRepairs } from "../../../src/editor/diagnostics/diagnostics-model.ts";
import {
  answers,
  repairFlow,
} from "../../../src/editor/diagnostics/repair-flow.ts";
import { repairRequests } from "../../../src/protocol/repair-flow.ts";
import { useMedia, webview } from "../../pages/pages.ts";

useMedia();

const prefix = "component.spook.issues.example.fix_flow.";
const [repair] = parseRepairs(
  {
    issues: [
      {
        domain: "spook",
        issue_domain: "script",
        issue_id: "issue-1",
        translation_key: "example",
        is_fixable: true,
      },
    ],
  },
  {
    [prefix + "step.init.menu_options.configure"]: "Configure",
    [prefix + "step.details.title"]: "Choose <script> settings",
    [prefix + "step.details.data.enabled"]: "Enabled",
    [prefix + "error.invalid"]: "Check the values",
    [prefix + "abort.manage"]: "Manage this in Settings",
  },
)!;
const id = "a".repeat(32);
const base = { flow_id: id, handler: "spook" };
test("menu and form use the registry owner, reject forged choices and preserve typed answers", async () => {
  const calls: unknown[] = [];
  const steps = [
    { ...base, type: "menu", step_id: "init", menu_options: ["configure"] },
    {
      ...base,
      type: "form",
      step_id: "details",
      errors: { base: "invalid" },
      data_schema: [
        { name: "count", type: "integer", required: true, min: 1, max: 4 },
        { name: "enabled", selector: { boolean: {} } },
        {
          name: "mode",
          type: "select",
          options: [
            ["a", "A"],
            ["b", "B"],
          ],
        },
        { name: "note", type: "string", default: '"><img src=x>' },
      ],
    },
    { ...base, type: "abort", reason: "manage" },
  ];
  const flow = repairFlow(repair, async (flowId, input) => {
    calls.push([flowId, input]);
    return steps.shift();
  })!;
  const menu = await flow.advance();
  assert.throws(() => answers(menu!.fields!, ["delete"]));
  const step = await flow.advance(["configure"]);
  assert.deepEqual(step?.errors, ["Check the values"]);
  const html = detailHtml(
    { type: "repair", item: repair },
    false,
    1,
    false,
    false,
    undefined,
    step,
  );
  assert.match(html, /Enabled/);
  assert.doesNotMatch(html, /<img|<script> settings/);
  assert.throws(() => answers(step.fields!, ["9", true, "b", ""]));
  const done = await flow.advance(["2", false, "b", ""]);
  assert.equal(done?.description, "Manage this in Settings");
  assert.deepEqual(calls, [
    [undefined, { handler: "spook", issue_id: "issue-1" }],
    [id, { next_step_id: "configure" }],
    [id, { count: 2, enabled: false, mode: "b" }],
  ]);
});
test("only a repair that was made is one to be happy about", async () => {
  const end = async (step: object) =>
    repairFlow(repair, async () => ({ ...base, ...step }))!.advance();
  const page = (step: Awaited<ReturnType<typeof end>>) =>
    detailHtml(
      { type: "repair", item: repair },
      false,
      1,
      false,
      false,
      undefined,
      step,
      false,
      webview,
    );
  const made = await end({ type: "create_entry" });
  assert.equal(made?.done, true);
  assert.match(page(made), /celebrating/);

  const off = await end({ type: "abort", reason: "manage" });
  assert.equal(off?.finished, true);
  assert.equal(off?.done, false);
  assert.doesNotMatch(page(off), /class="ghost|celebrating/);
});
test("unsupported forms are released and never submitted", async () => {
  const calls: unknown[] = [];
  const flow = repairFlow(repair, async (flowId, data) => {
    calls.push([flowId, data]);
    return {
      ...base,
      type: "form",
      step_id: "details",
      data_schema: [{ name: "device", selector: { device: {} } }],
    };
  })!;
  assert.equal((await flow.advance())?.fallback, true);
  await flow.advance([]);
  assert.deepEqual(calls, [
    [undefined, { handler: "spook", issue_id: "issue-1" }],
    [id, undefined],
  ]);
});
test("a lost response never replays a submission and auth is scoped to the repairs endpoint", async (t) => {
  let hits = 0,
    invalid = false;
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    hits++;
    assert.equal(url.href, "https://home.test/api/repairs/issues/fix/" + id);
    assert.equal(options.redirect, "error");
    assert.equal(options.method, "POST");
    return new Response(null, { status: 401 });
  });
  const request = repairRequests("https://home.test/" as Address, async () => ({
    accessToken: "example",
    invalidate() {
      invalid = true;
    },
  }));
  await assert.rejects(request("../invalid", {}, new AbortController().signal));
  await assert.rejects(request(id, {}, new AbortController().signal));
  assert.equal(hits, 1);
  assert.equal(invalid, true);
});
