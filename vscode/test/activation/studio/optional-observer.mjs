import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

export async function checkOptionalObserver(page, home, journal, open) {
  // Keep the lost-save and permission-change simulations disarmed.
  const log = journal + ".observer";
  writeFileSync(log, "", { flag: "wx" });
  try {
    await open();
    const lines = page.locator(".monaco-editor .view-line:visible");
    await lines.filter({ hasText: "Original" }).first().click();
    // Show Live Checks takes a snapshot. Wait for both subscriptions to settle.
    await page.waitForFunction(() => {
      const labels = [
        ...document.querySelectorAll(".monaco-editor .view-line span"),
      ]
        .filter((span) => span.getClientRects().length)
        .map((span) => getComputedStyle(span, "::after").content);
      return (
        labels.some((label) => /Listening|Triggered at/.test(label)) &&
        labels.some((label) => label.includes("Unavailable"))
      );
    });
    const picker = page.locator(".quick-input-widget");
    const rows = picker.locator(".monaco-list-row:visible");
    await page.keyboard.press("F1");
    await picker.locator("input").first().fill(">Spook: Show Live Checks");
    await rows.filter({ hasText: "Show Live Checks" }).first().click();
    await rows.filter({ hasText: "Condition unavailable" }).waitFor();
    await rows
      .filter({ hasText: /Trigger listening for changes|Trigger fired at/ })
      .waitFor();
    await page.keyboard.press("Escape");
    await lines.filter({ hasText: "Original" }).first().click();
    await page.keyboard.press("End");
    for (let i = 0; i < "Original".length; i++)
      await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.insertText("Studio update");
    await page.keyboard.press("ControlOrMeta+s");
    for (
      let i = 0;
      i < 60 && (await home.read("Automation")) !== "Studio update";
      i++
    )
      await delay(200);
    assert.equal(await home.read("Automation"), "Studio update");
    assert.equal(readFileSync(log, "utf8"), "denied\nsave\n");
    console.log(
      "Saved on the same connection with a listening trigger and unavailable condition",
    );
  } finally {
    rmSync(log, { force: true });
  }
}
