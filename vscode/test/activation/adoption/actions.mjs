import assert from "node:assert/strict";
import { expect } from "playwright/test";

export async function checkIntegration(page, home, { remove = true } = {}) {
  const picker = page.locator(".quick-input-widget");
  // Right after a reload, the file search can come back empty and stay so.
  await expect(async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+p");
    await picker.locator("input").first().fill("prism.yaml");
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: "prism.yaml" })
      .first()
      .click({ timeout: 5000 });
  }).toPass({ timeout: 30000 });
  const lines = page.locator(".monaco-editor .view-line:visible");
  const rows = page.locator(".suggest-widget .monaco-list-row:visible");
  async function suggest(text, back = 0) {
    await page.keyboard.press("Escape");
    await lines.filter({ hasText: text }).first().click();
    await page.keyboard.press("End");
    for (let i = 0; i < back; i++) await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Control+Space");
  }
  await suggest("prism.pulse", 5);
  await rows.filter({ hasText: "prism.pulse" }).first().waitFor();
  await rows
    .filter({ hasText: "prism.pulse" })
    .filter({ hasText: "Prism pulse" })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  const action = lines
    .filter({ hasText: "prism.pulse" })
    .locator("span")
    .filter({ hasText: "prism.pulse" })
    .last();
  const hover = page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "Prism pulse" })
    .first();
  // Closing suggestions can redraw the span under a stationary pointer.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await action.hover();
    await hover.waitFor({ timeout: 1500 });
  }).toPass({ timeout: 8000 });
  await hover
    .filter({ hasText: /Required\s*·\s*pattern/ })
    .first()
    .waitFor();
  await suggest("pattern:", "ttern: ".length);
  await rows.filter({ hasText: "pattern" }).first().waitFor();
  await suggest("pattern:");
  for (const hasText of ["ripples", "waves"])
    await rows.filter({ hasText }).first().waitFor();
  await page.keyboard.press("Escape");
  if (!remove) return;
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(home.url + "/api/services/prism/remove", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + home.token,
      "Content-Type": "application/json",
    },
    body: "{}",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  await expect
    .poll(
      async () => {
        await suggest("prism.pulse", 5);
        await rows
          .filter({ hasText: "prism.remove" })
          .first()
          .waitFor({ timeout: 3000 });
        return rows.filter({ hasText: "prism.pulse" }).count();
      },
      { timeout: 8000 },
    )
    .toBe(0);
  await page.keyboard.press("Escape");
  console.log(
    "Verified custom action, translated hover, select options and live removal",
  );
}
