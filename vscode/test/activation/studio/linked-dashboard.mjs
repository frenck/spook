import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { openFile, runCommand } from "../palette.mjs";

// The offline rename changes the second view in the Studio workspace.
// Keep Lounge at the same path on the disposable home.
export function installLinkedDashboard(config) {
  appendFileSync(
    join(config, "configuration.yaml"),
    `
lovelace:
  dashboards:
    rooms-board:
      mode: yaml
      title: Rooms
      filename: rooms.yaml
`,
  );
  writeFileSync(
    join(config, "rooms.yaml"),
    `views:
  - title: Lounge
    path: lounge
    cards: []
`,
  );
}

export async function checkLinkedDashboard(page, home) {
  await copyLink(page, home, true);
  await page.reload();
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await copyLink(page, home, false);
  console.log("Studio remembered the corrected browser prefix across reload");
}

async function copyLink(page, home, prompt) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  await openFile(page, "rooms.yaml");
  await page.locator(".tab.active").filter({ hasText: "rooms.yaml" }).waitFor();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "title: Lounge" })
    .first()
    .click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");

  const context = page.context();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(page.url()).origin,
  });
  try {
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await runCommand(page, "Spook: Copy Saved Dashboard Link");
    if (prompt) {
      await picker
        .getByText(/Enter the Home Assistant address/)
        .first()
        .waitFor();
      await input.fill(home.url + "/proxy/ha/api/hassio_ingress/example/");
      await picker
        .getByText(/private session path/)
        .first()
        .waitFor();
      await input.fill(home.url + "/proxy/ha");
      await page.keyboard.press("Enter");
    }
    await page.waitForFunction(
      async (expected) => (await navigator.clipboard.readText()) === expected,
      home.url + "/proxy/ha/rooms-board/lounge",
      { polling: 100 },
    );
  } finally {
    await context.clearPermissions();
  }
  await page.keyboard.press("ControlOrMeta+w");
  await page
    .locator(".tab.active")
    .filter({ hasText: "rooms.yaml" })
    .waitFor({ state: "hidden" });
  console.log(
    "Copied the Lounge dashboard view URL with the Studio browser path prefix",
  );
}
