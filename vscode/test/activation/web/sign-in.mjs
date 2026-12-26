import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { testHome } from "./home.mjs";
import { workbench } from "./workbench.mjs";

// Each denial on an interactive reconnect and a part of the notice it shows. Two
// that show the same one do not follow each other, so none is taken for the next.
const refusals = [
  ["client_too_old", "Update the Spook extension"],
  ["server_too_old", "Update the Spook integration"],
  ["home_assistant_too_old", "Home Assistant 2025.1.1 is installed"],
  ["malformed_protocol", "Unexpected Home Assistant response"],
  ["unauthorized", "administrator"],
  ["no_overlap", "Unexpected Home Assistant response"],
];

await workbench(testHome, async ({ home, page, command, status, picker }) => {
  async function waitFor(field, expected, source = home.counts) {
    for (let i = 0; i < 100; i++) {
      if (source[field] === expected) return;
      await delay(100);
    }
    throw new Error("Missing " + field);
  }
  await command("Connect to Home Assistant");
  await page.getByPlaceholder("https://home.example.com").fill(home.url);
  await page.keyboard.press("Enter");
  await status("Test Home");

  // A device can be searchable even when the home exposes no entity for it.
  await command("Search Devices, Areas and Entities");
  const input = picker.locator("input").first();
  await picker
    .getByText("Search Devices, Areas and Entities · Test Home", {
      exact: true,
    })
    .waitFor();
  await input.fill("Empty hub");
  await input.press("Enter");
  await picker
    .locator(".monaco-list-row.focused")
    .filter({ hasText: "Empty hub" })
    .waitFor();
  await page.keyboard.press("Enter");
  const dialog = page
    .locator(".monaco-dialog-box")
    .filter({ hasText: "No visible entities for “Empty hub” on Test Home." });
  await dialog
    .getByRole("button", { name: "Open Device in Home Assistant" })
    .waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  console.log("Reached and cancelled the empty device link by keyboard");

  // VS Code shows no popup for a notice that follows others too quickly. The
  // notification list has them all.
  const listed = (notice) =>
    page
      .locator(".notifications-center .notification-list-item")
      .filter({ hasText: notice })
      .first();
  const showNotices = () => command("Notifications: Show Notifications", "");

  async function rejectedReconnect(scenario, notice) {
    home.deny(scenario);
    try {
      await command("Reconnect to Home Assistant");
      await showNotices();
      await listed(notice).waitFor();
      await command("Notifications: Clear All Notifications", "");
      await listed(notice).waitFor({ state: "hidden" });
    } finally {
      home.allow();
    }
  }
  for (const [scenario, notice] of refusals)
    await rejectedReconnect(scenario, notice);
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

  await status("Test Home");
  await rejectedReconnect(
    "different_account",
    "different Home Assistant account",
  );
  await waitFor("closed", true, home.changedAccount);
  assert.equal(home.counts.handshake, 2);
  const { requests } = home.changedAccount;
  assert.ok(requests.includes("auth/current_user"));
  assert.deepEqual(
    requests.filter(
      (type) => !["auth/current_user", "get_config"].includes(type),
    ),
    [],
    "The changed account received commands before it was rejected",
  );
  await status("Test Home");

  await command("Reconnect to Home Assistant");
  await waitFor("handshake", 3);
  await status("Test Home");
  home.expire();
  await showNotices();
  const signIn = listed("Home Assistant rejected this session").getByRole(
    "button",
    { name: "Sign In", exact: true },
  );
  await signIn.waitFor();
  assert.equal(home.counts.authorize, 1);
  assert.equal(home.counts.handshake, 3);
  await signIn.click();
  await waitFor("handshake", 4);
  await status("Test Home");
  console.log("Recovered an expired session only after choosing Sign In");
  await command("Sign Out");
  await picker
    .locator(".monaco-list-row")
    .filter({ hasText: home.url })
    .first()
    .click();
  await waitFor("revoke", 1);
  await status("Spook: Disconnected");
  assert.deepEqual(home.counts, {
    authorize: 2,
    exchange: 2,
    // One refresh per reconnect, denied or not.
    refresh: refusals.length + 2,
    handshake: 4,
    revoke: 1,
  });
  console.log("Spook web authorization, reconnect and sign-out passed");
});
