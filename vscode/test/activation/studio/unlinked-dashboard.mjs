import assert from "node:assert/strict";
import { withSocket } from "../web/home/dashboard.mjs";

export async function checkUnlinkedDashboard(page, home) {
  // Read the home directly so a cached picker cannot hide a new dashboard.
  const dashboards = () =>
    withSocket(home.url, home.token, async (command) => {
      const items = await command("lovelace/dashboards/list");
      return items
        .map(({ url_path, mode }) => ({ url_path, mode }))
        .sort((a, b) => a.url_path.localeCompare(b.url_path));
    });
  const before = await dashboards();
  assert.deepEqual(
    before.filter(({ url_path }) => url_path === "rooms-board"),
    [{ url_path: "rooms-board", mode: "yaml" }],
  );

  const tabs = page.locator(".tab:visible");
  const original = await tabs.allTextContents();
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  await page.keyboard.press("F1");
  await picker.locator("input").first().fill(">Spook: Open Dashboard");
  await rows.filter({ hasText: "Open Dashboard" }).first().click();
  await rows
    .filter({ hasText: "rooms-board" })
    .filter({ hasText: "YAML file · Requires a linked source" })
    .click();
  await page
    .getByText(/loads rooms-board from YAML.*couldn't identify a unique source/)
    .first()
    .waitFor();
  assert.deepEqual(await dashboards(), before);
  assert.deepEqual(await tabs.allTextContents(), original);
  console.log(
    "Opening an unlinked YAML dashboard left the tabs and Home Assistant dashboard list unchanged",
  );
}
