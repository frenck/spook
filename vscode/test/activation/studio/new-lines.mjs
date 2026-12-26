import { undoTo } from "./undo.mjs";

// Type values as a person would. The brackets VS Code adds, the cursor and
// undo all have to survive the move to a new line.
export async function checkNewLines(page) {
  const { keyboard } = page;
  const lines = page.locator(".monaco-editor .view-line:visible");
  const suggestion = page
    .locator(".suggest-widget .monaco-list-row:visible")
    .first();
  const clean = page
    .locator(".tab.active:not(.dirty):visible")
    .filter({ hasText: "browser_smoke.yaml" });
  const original = lines.filter({ hasText: "description: Studio update" });
  const line = (pattern) => lines.filter({ hasText: pattern }).waitFor();
  await clean.waitFor();
  await original.click();

  await keyboard.press("ControlOrMeta+a");
  await keyboard.insertText("alias: New lines\n");
  // VS Code only closes brackets on lines it has tokenized.
  await page.waitForTimeout(1000);
  await keyboard.type("room: {{", { delay: 50 });
  await line(/^room:\s>$/);
  await line(/^\s{2}\{\{\}\}$/);
  // Moving the template must not cost you the list of functions.
  await suggestion.waitFor();
  await keyboard.press("Escape");

  // Typing the closing brackets goes over the ones VS Code added.
  await keyboard.type(" 5 }}", { delay: 50 });
  await line(/^\s{2}\{\{\s5\s\}\}$/);
  await keyboard.press("Escape");
  const sameLine = lines.filter({ hasText: /^room:\s\{\{\}\}$/ });
  await undoTo(page, sameLine);
  // It stays there, also when you type on.
  await keyboard.type(" 7");
  await line(/^room:\s\{\{\s7\}\}$/);
  await keyboard.press("Escape");
  await undoTo(page, original);
  await clean.waitFor();

  // A person's pace, and one that outruns the edit.
  for (const delay of [100, 0]) {
    await original.click();
    await keyboard.press("ControlOrMeta+a");
    await keyboard.insertText("alias: New lines\n");
    await keyboard.type("entity_id: - light.one", { delay });
    await line(/^entity_id:$/);
    await line(/^\s{2}-\slight\.one$/);
    await keyboard.press("Escape");
    await undoTo(page, original);
    await clean.waitFor();
  }
  console.log(
    "Moved a typed template and list to their own lines and undid it",
  );
}
