import { expect } from "playwright/test";

import { moveTo, openFile, revertFile } from "../palette.mjs";

// A revert puts back the end of a file with a line break. That looks like Enter
// behind the last item of the list, but nobody typed it.
export async function checkRevert(page) {
  const lines = page.locator(".monaco-editor .view-line:visible");
  const tab = page.locator(".tab.active").filter({ hasText: "unrelated.yaml" });
  await openFile(page, "unrelated.yaml");
  await lines.filter({ hasText: "- Keep this file outside" }).first().click();

  await moveTo(page, "end");
  await page.keyboard.insertText("# Added\nmore: text");
  await lines.filter({ hasText: "more: text" }).waitFor();
  await page.keyboard.press("Escape");
  await revertFile(page, "unrelated.yaml");

  // An edit of Spook would come right after the revert.
  await page.waitForTimeout(1000);
  await expect(tab).not.toHaveClass(/dirty/);
  await expect(lines.filter({ hasText: /^\s*-/ })).toHaveCount(1);
  console.log("Reverted text at the end of a list without adding a new item");
}
