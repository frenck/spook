import assert from "node:assert/strict";

// Exercise the accessibility tree and keyboard path. No platform speech
// synthesizer is involved in this headless profile.
export async function checkAccessibleChecks(page) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const first = picker.locator(".monaco-list-row:visible").first();
  async function pick(value, expected) {
    await input.fill(value);
    await first.filter({ hasText: expected }).waitFor();
    await keyboard.press("Enter");
  }
  async function command(name) {
    await keyboard.press("F1");
    await pick(">Spook: " + name, name);
  }
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await page.locator(".monaco-workbench.hc-black").waitFor();
  await command("Open Automation");
  await pick("Hallway lighting", "Hallway lighting");
  await picker.waitFor({ state: "hidden" });

  // The high-contrast theme must expose a text verdict alongside the icon.
  const number = await page.waitForFunction(() => {
    const lines = [
      ...document.querySelectorAll(".monaco-editor.focused .view-line"),
    ];
    const index = lines.findIndex((line) =>
      line.textContent.includes("numeric_state"),
    );
    if (index < 0) return;
    if (
      [...lines[index].querySelectorAll("span")].some((span) =>
        getComputedStyle(span, "::after").content.includes("Condition passes"),
      )
    )
      return index + 1;
  });
  const line = await number.jsonValue();
  await number.dispose();
  assert.ok(line > 1);
  await command("Show Live Checks");
  await input.fill("Condition passes");
  const option = picker.getByRole("option", {
    name: new RegExp("Line " + line + " .*Condition passes"),
  });
  await option.waitFor();
  await page.waitForFunction(
    (row) =>
      row.id &&
      document.activeElement?.getAttribute("aria-activedescendant") === row.id,
    await option.elementHandle(),
  );
  await keyboard.press("Enter");
  await picker.waitFor({ state: "hidden" });
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Ln " + line + ", Col " })
    .first()
    .waitFor();
  await keyboard.press("ArrowLeft");
  await keyboard.press("ControlOrMeta+k");
  await keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "Condition passes now" })
    .first()
    .waitFor();
  await keyboard.press("Escape");
  console.log(
    "Verified accessible live verdict, high contrast text and keyboard navigation",
  );
}
