import manifest from "../../package.json" with { type: "json" };

import messages from "../../package.nls.json" with { type: "json" };

export async function menuAction(page, name) {
  const { keyboard } = page;
  await keyboard.press("Shift+F10");
  const action = page.getByRole("menuitem", { name, exact: true });
  await action.waitFor();
  await keyboard.press("Home");
  const active = action.and(page.locator(":focus"));
  for (let i = 0; i < 12 && !(await active.isVisible()); i++)
    await keyboard.press("ArrowDown");
  await active.waitFor();
  await keyboard.press("Enter");
  await action.waitFor({ state: "hidden" });
}

// A visible pane may still leave keyboard focus in the previous view.
export async function focusSidebarViews(page) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const first = picker.locator(".monaco-list-row:visible").first();
  const header = page.locator(".sidebar .pane:focus-within .pane-header");
  for (const [container, views] of Object.entries(manifest.contributes.views)) {
    const category = manifest.contributes.viewsContainers.activitybar.find(
      (item) => item.id === container,
    ).title;
    for (const { id, name: key, type } of views) {
      const name = messages[key.slice(1, -1)];
      const title = category + ": Focus on " + name + " View";
      // Loading an empty view can replace its tree with a welcome message.
      for (let attempt = 0; ; attempt++) {
        try {
          await page.keyboard.press("F1");
          await input.fill(">" + title);
          await first.filter({ hasText: title }).waitFor({ timeout: 2000 });
          await page.keyboard.press("Enter");
          await picker.waitFor({ state: "hidden" });
          if (type === "webview") {
            // VS Code positions the webview iframe outside its sidebar pane.
            const focus = await page.waitForFunction(
              () =>
                document.activeElement?.matches("iframe.webview") &&
                document.activeElement.name,
            );
            const frame = await focus.jsonValue();
            const icons = page
              .frameLocator(`iframe.webview[name="${frame}"]`)
              .frameLocator("iframe#active-frame");
            await icons
              .getByRole("searchbox", { name: "Search icons" })
              .waitFor();
            break;
          }
          const heading = id === "spook.home" ? "Test Home" : name;
          await header.filter({ hasText: heading }).waitFor({ timeout: 1500 });
          break;
        } catch (error) {
          if (error.name !== "TimeoutError" || attempt === 2) throw error;
          if (await picker.isVisible()) {
            await page.keyboard.press("Escape");
            await picker.waitFor({ state: "hidden" });
          }
        }
      }
    }
  }
  console.log("Focused every Spook sidebar view from the keyboard");
}
