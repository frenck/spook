import { expect } from "playwright/test";

export async function checkListing(page, version) {
  const title = "Spook for Home Assistant";
  await page.keyboard.press("ControlOrMeta+Shift+x");
  const extensions = page.locator(".extensions-viewlet:visible");
  await extensions
    .locator(".extensions-search-container .monaco-editor")
    .click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("@installed spook");
  await extensions
    .locator(".extension-list-item .header")
    .getByText(title, { exact: true })
    .first()
    .click();

  const listing = page.locator(".extension-editor:visible");
  await expect(listing.locator(".header .title .name")).toHaveText(title);
  const installed = listing.locator(".more-info-container").first();
  await expect(
    installed.getByText("frenck.spook", { exact: true }),
  ).toBeVisible();
  await expect(installed.getByText(version, { exact: true })).toBeVisible();

  const icon = listing.locator(".header .extension-icon img.icon");
  await expect(icon).toBeVisible();
  await expect
    .poll(() =>
      icon.evaluate(
        (image) =>
          image.complete &&
          image.naturalWidth > 0 &&
          decodeURIComponent(image.currentSrc).includes("/dist/spook.png"),
      ),
    )
    .toBe(true);

  // The README is rendered inside the webview's nested content frame.
  await page
    .frameLocator("iframe.webview:visible")
    .frameLocator("iframe#active-frame")
    .getByRole("heading", { name: "Get started", exact: true })
    .waitFor();
  await page.locator(".tab.active").filter({ hasText: title }).click();
  await page.keyboard.press("ControlOrMeta+w");
  await listing.waitFor({ state: "hidden" });
  await page.keyboard.press("ControlOrMeta+Shift+e");
  await page.locator(".explorer-viewlet:visible").waitFor();
}
