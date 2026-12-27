// VS Code splits the inserted text into words. Wait after every undo, or the
// next one reaches into earlier edits.
export async function undoTo(page, line) {
  for (let step = 0; ; step++) {
    await page.keyboard.press("ControlOrMeta+z");
    try {
      await line.waitFor({ timeout: 500 });
      return;
    } catch (error) {
      if (step === 30 || error.name !== "TimeoutError") throw error;
    }
  }
}
