import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { expect } from "playwright/test";

// Browser smoke is open after checkEditors. Leave it open, with its original
// description restored, for checkLostReply and the rollback checks.
export async function checkLateReply(page, home, journal) {
  const events = () => readFileSync(journal, "utf8").trim().split("\n");
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const tab = page.locator(".tab").filter({ hasText: "browser_smoke.yaml" });
  const lines = page.locator(".monaco-editor .view-line:visible");
  const description = lines.filter({ hasText: /^description:/ }).first();
  const original = await home.read("Automation");
  const submitted = "Late save reply";

  async function command(name) {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + name);
    await rows
      .filter({ hasText: name.split(": ")[1] })
      .first()
      .click();
  }
  async function reopen(expected) {
    await command("Spook: Open Automation");
    await rows.filter({ hasText: "Browser smoke" }).first().click();
    await tab.and(page.locator(".active")).waitFor();
    await expect(description).toHaveText("description: " + expected);
  }

  await command("Notifications: Clear All Notifications");
  await expect(description).toHaveText("description: " + original);
  await description.click();
  await page.keyboard.press("End");
  for (const _ of original) await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.insertText(submitted);
  await expect(description).toHaveText("description: " + submitted);
  writeFileSync(journal, "late\n", { flag: "wx" });
  try {
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(events, { timeout: 15000 }).toContain("held");
    expect(await home.read("Automation")).toBe(submitted);
    await command("View: Close Editor");
    await tab.waitFor({ state: "hidden" });
    appendFileSync(journal, "release\n");
    await page
      .getByText(
        /reload was not confirmed.*Simulated reload failure.*Review Previous Revision/,
      )
      .first()
      .waitFor();

    await reopen(submitted);
    await command("Spook: Review Previous Revision After Reload Failure");
    const diff = page
      .locator(".tab.active")
      .filter({ hasText: "Saved ↔ Previous" });
    await diff.waitFor();
    const diffLines = page.locator(".monaco-diff-editor .view-line:visible");
    await diffLines.filter({ hasText: submitted }).first().waitFor();
    await diffLines.filter({ hasText: original }).first().waitFor();
    // Restore Locally is an optional notification action. Dismiss it.
    const restore = page.getByRole("button", {
      name: "Restore Locally",
      exact: true,
    });
    await restore.waitFor();
    await command("Notifications: Clear All Notifications");
    await restore.waitFor({ state: "hidden" });
    await command("View: Close Editor");
    await diff.waitFor({ state: "hidden" });
    await expect(description).toHaveText("description: " + submitted);
    expect(await home.read("Automation")).toBe(submitted);
    expect(events().filter((event) => event === "save")).toHaveLength(1);
  } finally {
    rmSync(journal, { force: true });
  }
  await command("View: Close Editor");
  await tab.waitFor({ state: "hidden" });
  await home.changeDescription("Automation", original);
  await reopen(original);
  console.log(
    "Reviewed the previous revision after closing during a save without repeating the write",
  );
}
