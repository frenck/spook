import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { testHome } from "./home.mjs";
import { workbench } from "./workbench.mjs";

// Each denial on an interactive reconnect and a part of the notice it shows.
const refusals = [
  ["client_too_old", "Update the Spook extension"],
  ["server_too_old", "Update the Spook integration"],
  ["home_assistant_too_old", "Home Assistant 2025.1.1 is installed"],
  ["unauthorized", "administrator"],
  ["malformed_protocol", "Unexpected Home Assistant response"],
];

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

  for (const [scenario, notice] of refusals) {
    home.deny(scenario);
    try {
      await command("Reconnect to Home Assistant");
      const toast = page
        .locator(".notification-toast")
        .filter({ hasText: notice })
        .first();
      await toast.waitFor();
      await toast.hover();
      await toast
        .locator(".codicon-notifications-clear, .codicon-close")
        .first()
        .click();
      await toast.waitFor({ state: "hidden" });
    } finally {
      home.allow();
    }
  }
  assert.deepEqual(
    home.refused.handshakes,
    refusals.map(([scenario]) => scenario),
  );
  assert.equal(
    home.refused.requests,
    0,
    "A denied socket accepted an operation",
  );
  assert.equal(home.counts.handshake, 1);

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
    // One refresh per reconnect, denied or not.
    refresh: refusals.length + 1,
    handshake: 2,
    revoke: 1,
  });
  console.log("Spook web authorization, reconnect and sign-out passed");
});
