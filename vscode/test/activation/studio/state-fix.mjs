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
  await rows.filter({ hasText: "Input example" }).first().click();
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
  await line(/sleep_mode',\s*'On'/).click();
  await keyboard.press("End");
  for (let i = 0; i < 9; i++) await keyboard.press("ArrowLeft");
  await command("Check Templates");
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "1 template finding" })
    .first()
    .waitFor();
  await keyboard.press("ControlOrMeta+.");
  await page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({ hasText: "Change “On” to “on”" })
    .first()
    .click();
  await line(/sleep_mode',\s*'on'/).waitFor();
  await keyboard.press("ControlOrMeta+z");
  await line(/sleep_mode',\s*'On'/).waitFor();
  await keyboard.press("ControlOrMeta+z");
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "input_example.yaml" })
    .waitFor();
  console.log(
    "Corrected a literal Jinja state comparison and undid both draft edits",
  );
}
