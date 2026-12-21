import { workbench } from "./workbench.mjs";

// test-web serves the base package.nls.json for additional built-ins. Test
// runtime translation in the worker and webview independently of that label.
await workbench(
  async () => undefined,
  async ({ page, picker }) => {
    // The palette snapshots commands as it opens. Wait for the extension's
    // contributions to reach the workbench before opening it.
    await page.locator('.activitybar [aria-label^="Spook"]').first().waitFor();
    await page.keyboard.press("F1");
    await picker.locator("input").first().fill(">Spook:");
    await picker
      .locator(".monaco-list-row")
      .filter({ hasText: /Get Started with Spook|Aan de slag met Spook/ })
      .first()
      .click();
    await page
      .frameLocator("iframe.webview:visible")
      .frameLocator("iframe#active-frame")
      .getByRole("heading", { name: "Welkom bij Spook", exact: true })
      .waitFor();
    console.log("Verified Dutch web extension host and Welcome tab");
  },
  "nl",
);
