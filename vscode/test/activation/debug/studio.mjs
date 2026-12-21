import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "./socket.mjs";

async function until(check) {
  const limit = Date.now() + 10000;
  do {
    if (await check()) return;
    await delay(50);
  } while (Date.now() < limit);
  throw new Error("Timed out waiting for Home Assistant debugger state");
}

export async function checkDebugger(page, home) {
  const observer = await connect(home);
  const list = () => observer.request("trace/debug/breakpoint/list");
  const rows = page.locator(".quick-input-widget .monaco-list-row:visible");
  async function command(name) {
    await page.keyboard.press("F1");
    await page
      .locator(".quick-input-widget input")
      .first()
      .fill(">" + name);
    await rows.filter({ hasText: name }).first().click();
  }
  try {
    await command("Spook: Open Script");
    await rows.filter({ hasText: "Trace example" }).first().click();
    await page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText: "Second condition check" })
      .first()
      .click();
    await page
      .locator(".statusbar-item:visible")
      .filter({ hasText: "Ln 7," })
      .first()
      .waitFor();
    await page.keyboard.press("F9");
    await page
      .locator(".glyph-margin-widgets .codicon-debug-breakpoint")
      .first()
      .waitFor();
    assert.deepEqual(await list(), []);
    await page.keyboard.press("F5");
    await page
      .getByRole("button", { name: "Attach Debugger", exact: true })
      .click();
    await until(async () => (await list()).length > 0);
    const script = { domain: "script", item_id: "trace_example" };
    assert.deepEqual(await list(), [
      { ...script, node: "sequence/1", run_id: "*" },
    ]);
    await observer.subscribe();
    await observer.request("call_service", {
      domain: "script",
      service: "turn_on",
      service_data: {
        entity_id: "script.relocated",
        variables: {
          samples: [{ level: 42, note: "private text" }],
          count: 17,
          note: "private text",
        },
      },
    });
    const hit = await observer.hit();
    assert.equal(hit.node, "sequence/1");
    await page
      .locator('.debug-toolbar [aria-label*="Continue"]')
      .first()
      .waitFor();
    await command("Debug: Focus on Variables View");
    const current = page
      .getByRole("treeitem", { name: /Current variables/ })
      .first();
    await current.waitFor();
    if ((await current.getAttribute("aria-expanded")) === "false") {
      await current.locator(".monaco-tl-twistie").click();
    }
    await page
      .getByRole("treeitem", { name: /count.*17/ })
      .first()
      .waitFor();
    // Collapse the snapshot to inspect the earlier visit independently.
    await current.locator(".monaco-tl-twistie").click();
    const history = page
      .getByRole("treeitem", { name: /Earlier change 1 .*sequence\/0/ })
      .first();
    await history.waitFor();
    if ((await history.getAttribute("aria-expanded")) === "false") {
      await history.locator(".monaco-tl-twistie").click();
    }
    await page
      .getByRole("treeitem", { name: /count.*17/ })
      .first()
      .waitFor();
    for (const name of [/samples.*1 item/, /\[0\].*2 fields/]) {
      const row = page.getByRole("treeitem", { name }).first();
      await row.waitFor();
      await row.locator(".monaco-tl-twistie").click();
    }
    await page
      .getByRole("treeitem", { name: /level.*42/ })
      .first()
      .waitFor();
    await page
      .getByRole("treeitem", { name: /note.*Text hidden/ })
      .first()
      .waitFor();
    await command("Spook: Stop Paused Home Assistant Run");
    await until(async () => {
      const trace = await observer.request("trace/get", {
        ...script,
        run_id: hit.run_id,
      });
      if (trace.state !== "stopped") return false;
      assert.equal(trace.script_execution, "cancelled");
      assert.equal(trace.last_step, hit.node);
      return true;
    });
    await page
      .locator('.debug-toolbar [aria-label*="Disconnect"]')
      .first()
      .click();
    await until(async () => (await list()).length === 0);
    console.log(
      "Set a native breakpoint, stopped the paused script and detached with another debugger connected",
    );
  } finally {
    observer.close();
  }
}
