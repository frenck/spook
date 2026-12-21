import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withSocket } from "../web/home/dashboard.mjs";

export async function checkUnlinkedSources(page, home, config) {
  // Read the home directly. A cached picker could hide a new dashboard,
  // and a managed file can change before its entities finish reloading.
  const dashboards = () =>
    withSocket(home.url, home.token, async (command) => {
      const items = await command("lovelace/dashboards/list");
      return items
        .map(({ url_path, mode }) => ({ url_path, mode }))
        .sort((a, b) => a.url_path.localeCompare(b.url_path));
    });
  const managed = () =>
    ["automations.yaml", "scripts.yaml"].map((file) =>
      readFileSync(join(config, file), "utf8"),
    );
  const before = await dashboards();
  assert.deepEqual(
    before.filter(({ url_path }) => url_path === "rooms-board"),
    [{ url_path: "rooms-board", mode: "yaml" }],
  );
  const files = managed();
  const tabs = page.locator(".tab:visible");
  const original = await tabs.allTextContents();
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  for (const [kind, id] of [
    ["Automation", "automation.yard_file_check"],
    ["Script", "script.porch_wait"],
    ["Dashboard", "rooms-board"],
  ]) {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">Spook: Open " + kind);
    await rows
      .filter({ hasText: "Open " + kind })
      .first()
      .click();
    await picker.getByText(`Open ${kind} · Test Home`).first().waitFor();
    await picker.locator("input").first().fill(id);
    await rows
      .filter({ hasText: id })
      .filter({ hasText: "YAML file · Requires a linked source" })
      .click();
    await page
      .getByText(
        `loads ${id} from YAML. Spook couldn't identify a unique source`,
      )
      .first()
      .waitFor();
    assert.deepEqual(await tabs.allTextContents(), original);
    assert.deepEqual(managed(), files);
    assert.deepEqual(await dashboards(), before);
  }
  console.log(
    "Opening unlinked YAML automations, scripts and dashboards left tabs and managed sources unchanged",
  );
}
