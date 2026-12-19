import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { testHome } from "./home.mjs";
import { workbench } from "./workbench.mjs";
await workbench(testHome, async ({ home, page, command, status, picker }) => {
  async function waitFor(field, expected) {
    for (let i = 0; i < 100; i++) {
      if (home.counts[field] === expected) return;
      await delay(100);
    }
    throw new Error("Missing " + field);
  }
  await command("Connect to Home Assistant");
  await page.getByPlaceholder("https://home.example.com").fill(home.url);
  await page.keyboard.press("Enter");
  await status("Test Home");
  await command("Reconnect to Home Assistant");
  await waitFor("handshake", 2);
  await status("Test Home");
  await command("Sign Out");
  await picker
    .locator(".monaco-list-row")
    .filter({ hasText: home.url })
    .first()
    .click();
  await waitFor("revoke", 1);
  await status("Spook: Disconnected");
  assert.deepEqual(home.counts, {
    authorize: 1,
    exchange: 1,
    refresh: 1,
    handshake: 2,
    revoke: 1,
  });
  console.log("Spook web authorization, reconnect and sign-out passed");
});
