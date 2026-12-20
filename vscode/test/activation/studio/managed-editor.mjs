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
  assert.equal(await home.read("Automation"), "Studio update");
  console.log(
    "Folded and searched a managed automation, then edited, undid and redid both matches across splits",
  );
}
