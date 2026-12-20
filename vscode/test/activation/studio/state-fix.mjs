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
  await keyboard.press("ControlOrMeta+a");
  await page.evaluate(
    (text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      document.activeElement.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    `alias: Input example
sequence: [{condition: template, value_template: "{{ is_state('input_boolean.sleep_mode', 'On') }}"}]`,
  );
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
    await command("Check Templates");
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
  console.log(
    "Verified direct and reviewed Jinja state fixes and undid all draft edits",
  );
}
