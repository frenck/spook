import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

export async function checkLostReply(page, home, journal, kind) {
  const events = () =>
    readFileSync(journal, "utf8").trim().split("\n").slice(1);
  const status = (hasText) =>
    page.locator(".statusbar-item:visible").filter({ hasText }).first();
  const line = (hasText) =>
    page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText })
      .first();
  const picker = page.locator(".quick-input-widget");
  async function command(name) {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + name);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: name.split(": ")[1] })
      .first()
      .click();
  }
  await command("Notifications: Clear All Notifications");
  await page
    .getByRole("button", { name: "Resolve Changes…", exact: true })
    .first()
    .waitFor({ state: "hidden" });
  if (kind !== "Automation") {
    await command("Spook: Open " + kind);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: "Browser smoke" })
      .first()
      .click();
  }
  const original = await home.read(kind);
  const submitted = original + " after reconnect";
  await line(original).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" after reconnect");
  await line(submitted).waitFor();
  await status("Local draft").waitFor();
  writeFileSync(journal, kind.toLowerCase() + "\n", { flag: "wx" });
  try {
    await page.keyboard.press("ControlOrMeta+s");
    await page
      .getByText(/Home Assistant may have saved your changes/)
      .first()
      .waitFor();
    await status("Test Home").waitFor();
    await status("Changed in Home Assistant").waitFor();
    assert.equal(await home.read(kind), submitted);
    assert.match(
      events().join(" "),
      /^read( read)* save dropped read( read)*$/,
    );
    const compare = page
      .locator(".notification-list-item")
      .getByRole("button", { name: "Compare with Saved", exact: true });
    if (!(await compare.isVisible()))
      await command("Notifications: Show Notifications");
    await compare.click();
    const diff = page
      .locator(".tab.active")
      .filter({ hasText: "Saved ↔ Draft" });
    await diff.waitFor();
    await command("View: Close Editor");
    await diff.waitFor({ state: "hidden" });
    await line(submitted).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" newer local edit");
    const newer = line("newer local edit");
    await newer.waitFor();
    const before = events().length;
    await page.keyboard.press("ControlOrMeta+s");
    await page
      .getByRole("button", { name: "Resolve Changes…", exact: true })
      .first()
      .waitFor();
    assert.deepEqual([...new Set(events().slice(before))], ["read"]);
    await newer.waitFor();
    assert.equal(await home.read(kind), submitted);
    await command("Spook: Reload from Home Assistant");
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await newer.waitFor({ state: "hidden" });
    await line(submitted).waitFor();
    console.log(
      kind +
        " reconnected after a lost save reply and read back before retry without a duplicate write",
    );
  } finally {
    rmSync(journal, { force: true });
  }
}
