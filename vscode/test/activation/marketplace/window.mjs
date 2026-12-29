// What every picture does in the window of VS Code.
import { readFileSync } from "node:fs";

import { runCommand } from "../palette.mjs";
import { homeName } from "./home.mjs";

const titles = JSON.parse(readFileSync("package.nls.json", "utf8"));

// The color of the ghost, the primary one of the Spook theme when it is dark.
const ghostColor = "#24fefd";

export const run = (page, command) =>
  runCommand(page, "Spook: " + titles["command.spook." + command]);

// The first line of the editor with this text in it.
export const line = (page, text) =>
  page
    .locator(".monaco-editor:visible .view-line")
    .filter({ hasText: text })
    .first();

async function pick(page, text) {
  await page
    .locator(".quick-input-widget .monaco-list-row:visible")
    .filter({ hasText: text })
    .first()
    .click();
}

export async function connected(page) {
  await page
    .locator(".statusbar-item")
    .filter({ hasText: homeName })
    .first()
    .waitFor();

  // Spook opens Home Assistant next to the folder of a home, which also signs
  // the browser of VS Code in. No picture is about that tab.
  await page
    .locator(".tab")
    .filter({ hasText: "Overview – Home Assistant" })
    .first()
    .waitFor();
  await runCommand(page, "View: Close All Editors");
}

export async function openAutomation(page, name) {
  await run(page, "openAutomation");
  await pick(page, name);
  await line(page, "brightness_pct").waitFor();
}

async function tabFrom(page, command) {
  const [tab] = await Promise.all([
    page.context().waitForEvent("page"),
    run(page, command),
  ]);
  return tab;
}

// The real dashboard beside its YAML. Returns the tab it is in.
export async function openDashboard(page, title) {
  await run(page, "openDashboard");
  await pick(page, title);
  await line(page, "light.christmas_tree").waitFor();
  const live = await tabFrom(page, "previewDashboard");
  await themed(live);
  await live.locator("hui-tile-card").first().waitFor();
  return live;
}

// Now and then a page never gets its themes. A reload fixes that.
async function themed(live) {
  const hasTheme = (timeout) =>
    live.waitForFunction(
      (color) =>
        getComputedStyle(document.documentElement).getPropertyValue(
          "--primary-color",
        ) === color,
      ghostColor,
      { timeout },
    );
  await hasTheme(6000).catch(async () => {
    await live.reload();
    await hasTheme(30000);
  });
}

// The sidebar of the home, with a few of its lists open.
export async function sidebar(page) {
  await run(page, "showPanel");
  const rows = page.locator(".part.sidebar .monaco-list-row");
  await rows.filter({ hasText: "Automations" }).first().waitFor();
  for (const name of [
    "Automations",
    "Lighting",
    "Dashboards",
    "Scripts",
    "Ground floor",
  ]) {
    const row = rows.filter({ hasText: name }).first();
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  }
}

// The window of a test says so in its title bar, and nobody is signed in to
// VS Code. Neither is about Spook.
export async function tidy(page) {
  await runCommand(page, "Notifications: Clear All Notifications");
  await page.addStyleTag({
    content: `.titlebar .action-item:is(
      [aria-label="Sign In"],
      [aria-label^="Open in Agents"]
    ) { display: none !important; }`,
  });
  await page.evaluate((title) => {
    const label = document.querySelector(
      ".command-center .search-label, .window-title",
    );
    if (label) label.textContent = title;
  }, homeName);
}
