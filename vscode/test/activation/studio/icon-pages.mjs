import assert from "node:assert/strict";

export async function checkIconPages(page) {
  const { keyboard } = page;
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await keyboard.press("F1");
  const picker = page.locator(".quick-input-widget");
  await picker.locator("input").first().fill(">Spook: Search Icons");
  await picker
    .locator(".monaco-list-row.focused:visible")
    .filter({ hasText: "Search Icons" })
    .waitFor();
  await keyboard.press("Enter");
  await picker.waitFor({ state: "hidden" });
  const gallery = page
    .frameLocator("iframe.webview")
    .frameLocator("#active-frame");
  const search = gallery.getByRole("searchbox", { name: "Search icons" });
  await search.and(gallery.locator(":focus")).waitFor();
  const grid = gallery.getByRole("listbox", { name: "Icons" });
  const options = grid.getByRole("option");
  await options.nth(63).waitFor();
  assert.equal(await options.count(), 64);
  await keyboard.press("ArrowDown");
  await keyboard.press("End");
  await keyboard.press("ArrowRight");
  const selected = grid.getByRole("option", { selected: true });
  await selected.and(gallery.locator(':focus[aria-posinset="65"]')).waitFor();
  assert.equal(await selected.count(), 1);
  const id = await selected.getAttribute("aria-label");
  assert.ok(id);
  assert.equal(await gallery.locator("footer code").textContent(), id);
  await keyboard.press("Escape");
  await search.and(gallery.locator(":focus")).waitFor();
  const open = page.getByRole("button", { name: /Open Icons in Editor/ });
  await open.click();
  const active = page.locator(".tab.active").filter({ hasText: /^Icons$/ });
  await active.waitFor();
  const full = page
    .frameLocator("iframe.webview:visible")
    .last()
    .frameLocator("#active-frame");
  const query = full
    .locator("main.expanded")
    .getByRole("searchbox", { name: "Search icons" });
  await query.fill("mdi:lightbulb");
  await full
    .getByRole("option", { name: "mdi:lightbulb", exact: true })
    .waitFor();
  await keyboard.press("F1");
  await picker.locator("input").first().fill(">Spook: Open Icons in Editor");
  await picker
    .locator(".monaco-list-row.focused:visible")
    .filter({ hasText: "Open Icons in Editor" })
    .click();
  await picker.waitFor({ state: "hidden" });
  await query.and(full.locator(":focus")).waitFor();
  assert.equal(await query.inputValue(), "mdi:lightbulb");
  assert.equal(
    await page
      .locator(".tab")
      .filter({ hasText: /^Icons$/ })
      .count(),
    1,
  );
  console.log(
    "Opened the full icon browser from the toolbar and returned via the command",
  );
  console.log("Moved keyboard focus from icon 64 to 65 and returned to search");
}
