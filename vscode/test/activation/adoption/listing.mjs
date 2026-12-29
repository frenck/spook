import { readFileSync } from "node:fs";

import { expect } from "playwright/test";

import { runCommand } from "../palette.mjs";

export async function checkListing(page, version) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await checkWalkthrough(page);
  // A candidate's tag is not public yet. Serve the exact release path locally.
  const { tag, version: integration } = JSON.parse(
    readFileSync("dist/release.json", "utf8"),
  );
  const showcase = `https://raw.githubusercontent.com/frenck/spook/${tag}/vscode/showcase/`;
  await page.route(showcase + "*.png", (route) =>
    route.fulfill({
      path: "showcase/" + route.request().url().slice(showcase.length),
      contentType: "image/png",
    }),
  );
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
  const content = page
    .frameLocator("iframe.webview:visible")
    .frameLocator("iframe#active-frame");
  await content
    .getByRole("heading", { name: "Get started", exact: true })
    .waitFor();
  await expect(
    content.getByText(/enter the address of your home, sign in/i).first(),
  ).toBeVisible();
  await expect(
    content.getByRole("link", { name: "Read the full guide" }),
  ).toHaveAttribute("href", /^https:\/\/spook\.boo\/vscode\?/);
  // Every picture of the page, from this release.
  const pictures = content.locator("img");
  const names = readFileSync("README.md", "utf8").match(
    /(?<=\]\(showcase\/)[^)]+/g,
  );
  await expect(pictures).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    const picture = pictures.nth(index);
    await expect(picture).toHaveAttribute("src", showcase + name);
    await expect(picture).toHaveAttribute("alt", /\w/);
    await expect
      .poll(() => picture.evaluate((img) => img.naturalWidth))
      .toBeGreaterThan(0);
  }
  await listing.getByText("Changelog", { exact: true }).click();
  await content
    .getByRole("heading", { name: integration, exact: true })
    .waitFor();
  const link = content.getByRole("link", {
    name: /Release notes for the Home Assistant integration/,
  });
  await expect(link).toHaveAttribute(
    "href",
    "https://github.com/frenck/spook/releases/tag/" +
      tag +
      "?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode",
  );
  await page.locator(".tab.active").filter({ hasText: title }).click();
  await page.keyboard.press("ControlOrMeta+w");
  await listing.waitFor({ state: "hidden" });
  await page.keyboard.press("ControlOrMeta+Shift+e");
  await page.locator(".explorer-viewlet:visible").waitFor();
}

async function checkWalkthrough(page) {
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  await runCommand(page, "Welcome: Open Walkthrough");
  await rows.filter({ hasText: "Get started with Spook" }).first().click();
  const heading = async (name) => {
    await expect
      .poll(
        async () =>
          (
            await Promise.all(
              page.frames().map((f) =>
                f
                  .locator("h1")
                  .allTextContents()
                  .catch(() => []),
              ),
            )
          ).flat(),
        { timeout: 5000 },
      )
      .toContain(name);
  };
  await heading("Where do you edit today?");
  const save = page.getByText("Save your change", { exact: true }).first();
  await save.waitFor();
  await page.getByText("Open an automation", { exact: true }).first().click();
  await heading("Pick a view in the Activity Bar");
  await page.getByText("Change something", { exact: true }).first().click();
  await heading("Try a light action");
  await expect
    .poll(async () => {
      const widths = await Promise.all(
        page.frames().map((frame) =>
          frame
            .locator('img[alt^="A hallway automation"]')
            .evaluateAll((images) => images.map((img) => img.naturalWidth))
            .catch(() => []),
        ),
      );
      return Math.max(0, ...widths.flat());
    })
    .toBeGreaterThan(0);
  await save.click();
  await heading("Check the destination");
  await page.getByText("Show Local Drafts", { exact: true }).first().click();
  await page
    .locator(".sidebar:visible")
    .getByText("Local Drafts", { exact: false })
    .first()
    .waitFor();
}
