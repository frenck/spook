import { expect } from "playwright/test";

// A template check may suggest a state, but it never publishes an edit.
export async function checkStateFix(page) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  async function command(name) {
    await keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">Spook: " + name);
    await rows.filter({ hasText: name }).first().click();
  }
  await command("Open Script");
  await rows
    .filter({ hasText: "Input example" })
    .filter({ hasText: "Save to Home Assistant · Auto Save stays local" })
    .first()
    .click();
  const line = (hasText) =>
    page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText })
      .first();
  await line("Input example").click();
  async function paste(value) {
    await keyboard.press("ControlOrMeta+a");
    await page.evaluate((text) => {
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
  }
  await paste(`alias: Input example
sequence: [{condition: template, value_template: "{{ is_state('input_boolean.sleep_mode', 'On') }}"}]`);
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Save to Home Assistant" })
    .first()
    .waitFor();
  const original = line(/sleep_mode',\s*'On'/);
  const corrected = line(/sleep_mode',\s*'on'/);
  const finding = page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "1 template finding" })
    .first();
  for (const review of [false, true]) {
    // Undo clears the diagnostic before the previous status message expires.
    if (review) await finding.waitFor({ state: "hidden" });
    await original.click();
    await keyboard.press("End");
    for (let i = 0; i < 9; i++) await keyboard.press("ArrowLeft");
    await command("Check Templates in Home Assistant");
    await finding.waitFor();
    await keyboard.press("ControlOrMeta+.");
    await page
      .locator(".action-widget .monaco-list-row:visible")
      .filter({
        hasText: review ? "Review “On” → “on”…" : "Change “On” to “on”",
      })
      .click();
    if (review) {
      const preview = page.locator(".panel:visible");
      const accept = preview
        .locator('[role="checkbox"][aria-checked=false]:visible')
        .first();
      await accept.waitFor();
      await original.waitFor();
      await accept.click();
      await preview.getByText("Apply", { exact: true }).first().click();
    }
    await corrected.click();
    await keyboard.press("ControlOrMeta+z");
    await original.waitFor();
  }
  await keyboard.press("ControlOrMeta+z");
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "input_example.yaml" })
    .waitFor();
  await line("Input example").click();
  await paste(`alias: Input example
sequence:
  - condition: state
    entity_id: input_boolean.sleep_mode
    state: onn`);
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Save to Home Assistant" })
    .first()
    .waitFor();
  const typo = line(/state:\s+onn/);
  await typo.click();
  await keyboard.press("End");
  await keyboard.press("ArrowLeft");
  await page
    .locator(".monaco-editor .squiggly-warning:visible")
    .first()
    .waitFor();
  const fixes = page.locator(".action-widget .monaco-list-row:visible");
  // VS Code drops the request for this menu when another warning arrives.
  await expect(async () => {
    await keyboard.press("ControlOrMeta+.");
    await fixes
      .filter({ hasText: 'Review “onn” → “"on"”…' })
      .waitFor({ timeout: 2000 });
  }).toPass({ timeout: 10000 });
  await fixes.filter({ hasText: 'Replace “onn” with “"on"”' }).click();
  await line(/state:\s+"on"/).click();
  await keyboard.press("ControlOrMeta+z");
  await typo.waitFor();
  await keyboard.press("ControlOrMeta+z");
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "input_example.yaml" })
    .waitFor();
  console.log("Verified YAML and Jinja state fixes and undid all draft edits");
}
