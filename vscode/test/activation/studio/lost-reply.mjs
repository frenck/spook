import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { runCommand } from "../palette.mjs";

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
    await runCommand(page, name);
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
  // Ctrl+S must stop at local parsing, even when Auto Save stages the
  // malformed draft. The journal observes writes to the actual WebSocket.
  await line(original).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("\nbroken: ] # PRIVATE_SENTINEL");
  const invalid = line("PRIVATE_SENTINEL");
  await invalid.waitFor();
  await page
    .locator(".monaco-editor .squiggly-error:visible")
    .first()
    .waitFor();
  writeFileSync(journal, kind.toLowerCase() + "\n", { flag: "wx" });
  try {
    await page.keyboard.press("ControlOrMeta+s");
    const error = page
      .locator(".notification-list-item:visible")
      .filter({ hasText: /Check the YAML at line \d+, column \d+\./ })
      .first();
    await error.waitFor();
    assert.doesNotMatch(await error.innerText(), /PRIVATE_SENTINEL/);
    await invalid.waitFor();
    assert.equal(await home.read(kind), original);
    assert.ok(!events().includes("save"));
    await invalid.click();
    await page.keyboard.press("ControlOrMeta+Shift+k");
    await invalid.waitFor({ state: "hidden" });
    await line(original).waitFor();
    console.log(
      kind + " rejected invalid YAML locally and kept the draft editable",
    );
  } finally {
    rmSync(journal, { force: true });
  }
  await command("Notifications: Clear All Notifications");
  const submitted = original + " after reconnect";
  await line(original).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" after reconnect");
  await line(submitted).waitFor();
  await status("Save to Test Home").waitFor();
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
    // The lost save changed the home, so there are two versions to compare with.
    await page
      .locator(".quick-input-widget .monaco-list-row")
      .filter({ hasText: "What Home Assistant has now." })
      .click();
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
