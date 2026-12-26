import assert from "node:assert/strict";

import { expect } from "playwright/test";

import { chooseFix } from "../review.mjs";
import { browserDashboard, dashboard } from "./home/dashboard.mjs";

export async function checkCardReview(page, picker, home) {
  const lines = page.locator(".monaco-editor .view-line:visible");
  const name = "name: Open kitchen";
  const card = lines.filter({ hasText: name });
  await card.click();
  const before = await lines.allTextContents();
  const diff = page.locator(".monaco-diff-editor:visible");
  const preview = diff.locator(
    ".modified-in-monaco-diff-editor .view-line:visible",
  );

  for (const answer of ["Cancel", "Apply"]) {
    await card.click();
    await chooseFix(page, "Copy Card To…");
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: "Garden" })
      .click();
    await expect(preview.filter({ hasText: name })).toHaveCount(2);
    for (const hasText of ["Keep this card", "Keep this view"])
      await preview.filter({ hasText }).waitFor();
    await page
      .locator(".notification-list-item")
      .filter({ hasText: "Apply the reviewed changes" })
      .getByRole("button", { name: answer, exact: true })
      .click();
    await diff.waitFor({ state: "hidden" });
    if (answer === "Apply") {
      await expect(card).toHaveCount(2);
      assert.deepEqual(
        await dashboard(home.url, home.token),
        browserDashboard(),
      );
      await card.last().click();
      await page.keyboard.press("ControlOrMeta+z");
    }
    await expect(lines).toHaveText(before);
  }
  await card.click();
  console.log(
    "Cancelled, applied and undid a dashboard card copy without publishing",
  );
}
