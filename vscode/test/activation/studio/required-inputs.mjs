// Accept a suggestion as a person would, and type into the field that follows.
export async function checkRequiredInputs(page) {
  const { keyboard } = page;
  const lines = page.locator(".monaco-editor .view-line:visible");
  const suggestions = page.locator(".suggest-widget .monaco-list-row:visible");
  const clean = page
    .locator(".tab.active:not(.dirty):visible")
    .filter({ hasText: "browser_smoke.yaml" });
  const original = lines.filter({ hasText: "description: Studio update" });
  await clean.waitFor();
  await original.click();

  await keyboard.press("ControlOrMeta+a");
  await keyboard.insertText(
    "alias: Required test\ntriggers: []\nactions:\n  - action: persistent_notification.cr",
  );
  const create = suggestions
    .filter({ hasText: "persistent_notification.create" })
    .first();
  for (let attempt = 0; ; attempt++) {
    await keyboard.press("Control+Space");
    try {
      await create.waitFor({ timeout: 1000 });
      break;
    } catch (error) {
      if (attempt === 5 || error.name !== "TimeoutError") throw error;
      await keyboard.press("Escape");
    }
  }
  await create.click();
  await lines.filter({ hasText: /^\s*message:\s*$/ }).waitFor();
  await keyboard.type("Hello");
  await lines.filter({ hasText: /^\s*message:\s+Hello$/ }).waitFor();
  await lines.filter({ hasText: /^\s*data:$/ }).waitFor();

  await keyboard.press("Escape");
  // One undo for the typing, and one for everything the action brought along.
  const data = lines.filter({ hasText: /^\s*data:$/ });
  await keyboard.press("ControlOrMeta+z");
  await lines.filter({ hasText: /^\s*message:\s*$/ }).waitFor();
  await keyboard.press("ControlOrMeta+z");
  await data.waitFor({ state: "hidden" });
  await lines
    .filter({ hasText: /action:\s+persistent_notification\.create$/ })
    .waitFor();

  // VS Code splits the inserted text into words. Wait after every undo, or the
  // next one reaches into earlier edits.
  for (let step = 0; ; step++) {
    await keyboard.press("ControlOrMeta+z");
    try {
      await original.waitFor({ timeout: 500 });
      break;
    } catch (error) {
      if (step === 30 || error.name !== "TimeoutError") throw error;
    }
  }
  await clean.waitFor();
  console.log(
    "Filled in the required data of an accepted action and undid the edit",
  );
}
