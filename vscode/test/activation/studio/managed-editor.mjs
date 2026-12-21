import assert from "node:assert/strict";

// Browser smoke is focused, clean and saved after checkCompeting.
export async function checkManagedEditor(page, home) {
  const { keyboard } = page;
  const tabs = page
    .locator(".tab.active:visible")
    .filter({ hasText: "browser_smoke.yaml" });
  const lines = page.locator(".monaco-editor .view-line:visible");
  const line = (hasText) => lines.filter({ hasText });
  await tabs.waitFor();
  await line("after:").waitFor();
  await line("conditions:").click();
  await keyboard.press("ControlOrMeta+k");
  await keyboard.press("ControlOrMeta+0");
  await line("after:").waitFor({ state: "hidden" });
  await keyboard.press("ControlOrMeta+k");
  await keyboard.press("ControlOrMeta+j");
  await line("after:").waitFor();

  const picker = page.locator(".quick-input-widget");
  await keyboard.press("F1");
  await picker.locator("input").first().fill(">View: Split Editor Right");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "Split Editor Right" })
    .first()
    .click();
  await tabs.nth(1).waitFor();
  await line("before:").nth(1).click();
  await keyboard.press("ControlOrMeta+f");
  const find = page.locator(".find-widget.visible textarea:visible").first();
  await find.press("ControlOrMeta+a");
  await keyboard.type(":30:");
  await page
    .locator(".find-widget.visible")
    .filter({ hasText: /of 2/ })
    .waitFor();
  await keyboard.press("Alt+Enter");
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /2 selections/i })
    .waitFor();
  await keyboard.insertText(":31:");
  async function both(minute) {
    for (const time of ["21", "07"])
      await line(time + ":" + minute + ":00")
        .nth(1)
        .waitFor();
  }
  await both("31");
  await keyboard.press("ControlOrMeta+z");
  await both("30");
  await keyboard.press(
    process.platform === "darwin" ? "Meta+Shift+z" : "Control+y",
  );
  await both("31");
  await keyboard.press("ControlOrMeta+z");
  await both("30");
  await page
    .locator(".tab.active.dirty:visible")
    .filter({ hasText: "browser_smoke.yaml" })
    .first()
    .waitFor({ state: "hidden" });
  await keyboard.press("ControlOrMeta+w");
  await tabs.nth(1).waitFor({ state: "hidden" });
  await tabs.waitFor();
  await line("description: Studio update").click();
  await checkSharedUndo(page, line, tabs);
  assert.equal(await home.read("Automation"), "Studio update");
  console.log(
    "Folded and searched a managed automation, then edited, undid and redid both matches across splits",
  );
}

async function checkSharedUndo(page, line, tabs) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const choices = picker.locator(".monaco-list-row:visible");
  async function command(name) {
    await keyboard.press("F1");
    await input.fill(">Spook: " + name);
    await choices
      .filter({
        has: page
          .locator(".label-name")
          .filter({ hasText: new RegExp("^Spook: " + name + "$") }),
      })
      .first()
      .click();
  }
  // Switch to the existing linked tab so a failed open cannot pass by
  // leaving the edited automation in the foreground.
  async function switchAway() {
    await page
      .locator(".tab:visible")
      .filter({ hasText: "automations.yaml" })
      .first()
      .click();
    await page
      .locator(".tab.active:visible")
      .filter({ hasText: "automations.yaml" })
      .waitFor();
    await line("Morning check").first().click();
  }

  // The original tab came from Open Automation. Reopen through both other
  // routes, then undo the original edit from the Explorer destination.
  // One keystroke is a single undo stop, independent of word boundaries.
  const marker = "Studio updates";
  await keyboard.press("End");
  await keyboard.press("s");
  await line(marker).waitFor();
  await switchAway();
  await command("Open…");
  await choices
    .filter({ hasText: "automation.browser_smoke" })
    .first()
    .waitFor();
  await input.fill("automation.browser_smoke");
  await choices
    .filter({ hasText: "Browser smoke" })
    .filter({ hasText: "automation.browser_smoke" })
    .first()
    .click();
  await tabs.waitFor();
  await line(marker).waitFor();

  await switchAway();
  await command("Show Home Assistant Documents");
  const rows = page.locator(".sidebar .monaco-list-row:visible");
  const folder = rows.filter({ hasText: /^Automations/ }).first();
  await folder.waitFor();
  if ((await folder.getAttribute("aria-expanded")) !== "true")
    await folder.locator(".monaco-tl-twistie").click();
  await rows
    .filter({ hasText: "Browser smoke" })
    .filter({ hasText: /(^|[^.])browser_smoke\.yaml/ })
    .first()
    .click();
  await tabs.waitFor();
  await line(marker).click();
  await keyboard.press("ControlOrMeta+z");
  await line(marker).waitFor({ state: "hidden" });
  await line(/^description:\s+Studio\s+update$/).waitFor();
  await tabs.and(page.locator(":not(.dirty)")).waitFor();
  assert.equal(
    await page
      .locator(".tab:visible")
      .filter({ hasText: "browser_smoke.yaml" })
      .count(),
    1,
  );
  console.log(
    "Shared one automation tab and undo history across Open Automation, Open and Explorer",
  );
}
