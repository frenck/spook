import manifest from "../../package.json" with { type: "json" };

import messages from "../../package.nls.json" with { type: "json" };
import { runCommand } from "./palette.mjs";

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

// A tree ignores the arrow keys while it loads its rows. Wait for each step to
// move the focus instead of spending all of them at once.
export async function arrowDownTo(page, row, limit) {
  const active = () =>
    document.activeElement?.getAttribute("aria-activedescendant");
  for (let i = 0; i < limit && !(await row.isVisible()); i++) {
    const before = await page.evaluate(active);
    await page.keyboard.press("ArrowDown");
    await page
      .waitForFunction(
        (id) =>
          document.activeElement?.getAttribute("aria-activedescendant") !== id,
        before,
        { timeout: 250 },
      )
      .catch((error) => {
        if (error.name !== "TimeoutError") throw error;
      });
  }
  await row.waitFor();
}

// A visible pane may still leave keyboard focus in the previous view.
export async function focusSidebarViews(page) {
  const picker = page.locator(".quick-input-widget");
  const header = page.locator(".sidebar .pane:focus-within .pane-header");
  // The view in Explorer only shows while a configuration folder waits.
  for (const container of manifest.contributes.viewsContainers.activitybar) {
    const category = container.title;
    const views = manifest.contributes.views[container.id];

    for (const { id, name: key, type } of views) {
      const name = messages[key.slice(1, -1)];
      const title = category + ": Focus on " + name + " View";
      // Loading an empty view can replace its tree with a welcome message.
      for (let attempt = 0; ; attempt++) {
        try {
          await runCommand(page, title);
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
