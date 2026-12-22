import assert from "node:assert/strict";
import { undoTo } from "./undo.mjs";

export async function checkCleanup(page, home) {
  const original = await home.read("Automation");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const line = (hasText) => lines.filter({ hasText }).first();
  const { keyboard } = page;
  const clean = page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "browser_smoke.yaml" });
  await clean.waitFor();
  await line("description: " + original).click();
  await keyboard.press("ControlOrMeta+a");
  const paste = (value) =>
    page.evaluate((text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      document.activeElement.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, value);
  // Pasting a whole automation already modernizes it. This one has to stay old.
  await paste(`alias: Browser smoke
description: Cleanup test
trigger:
  - platform: device
    device_id: abcdef0123456789abcdef0123456789
    domain: light
    entity_id: light.hallway
    type: turned_on
condition: []
`);
  await line("condition: []").waitFor();
  await paste(`action:
  - service: light.turn_on
    target:
      entity_id: light.hallway`);
  const warning = page
    .locator(".monaco-editor .squiggly-warning:visible")
    .first();
  await warning.waitFor();
  await line("service: light.turn_on").click();
  await keyboard.press("End");
  await keyboard.press("Home");
  await keyboard.press("ArrowRight");
  await keyboard.press("ArrowRight");
  await keyboard.press("ArrowRight");
  await keyboard.press("ControlOrMeta+.");
  await page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({ hasText: "Update all 5 legacy syntax uses in this draft" })
    .click();
  const preview = page.locator(".panel:visible");
  const unchecked = preview.locator(
    '[role="checkbox"][aria-checked=false]:visible',
  );
  await unchecked.first().waitFor();
  await line("platform: device").waitFor();
  await line("service: light.turn_on").waitFor();
  await unchecked.first().click();
  await preview.getByText("Apply", { exact: true }).first().click();
  for (const text of [
    "triggers:",
    "conditions: []",
    "actions:",
    "action: light.turn_on",
    "device_id: abcdef0123456789abcdef0123456789",
  ])
    await line(text).waitFor();

  // The key changes, but only the author can decide how to replace a device.
  await warning.waitFor();
  await line("trigger: device").click();
  await keyboard.press("End");
  await keyboard.press("ArrowLeft");
  await keyboard.press("ControlOrMeta+k");
  await keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "cleanup.deviceTrigger" })
    .first()
    .waitFor();
  await keyboard.press("Escape");

  await keyboard.press("ControlOrMeta+z");
  await line("platform: device").waitFor();
  await line("service: light.turn_on").waitFor();
  await undoTo(page, line("description: " + original));
  await clean.waitFor();
  assert.equal(await home.read("Automation"), original);
  console.log(
    "Reviewed the device trigger and undid all five draft cleanups without saving",
  );
}
