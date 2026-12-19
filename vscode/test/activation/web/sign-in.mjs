import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { open } from "@vscode/test-web";
import { chromium } from "playwright";
import { testHome } from "./home.mjs";

const origin = "http://localhost:19397";
const root = mkdtempSync(join(tmpdir(), "spook-sign-in-"));
let browser, server, home;
try {
  execFileSync("unzip", ["-q", "dist/spook.vsix", "extension/*", "-d", root]);
  server = await open({
    quality: "stable",
    testRunnerDataDir: resolve("node_modules/.cache/vscode-test-web"),
    host: "localhost",
    port: 19397,
    browserType: "none",
    extensionPaths: [join(root, "extension")],
  });
  home = await testHome();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  // test-web serves /callback but omits its route from the workbench settings.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const config = document.getElementById(
        "vscode-workbench-web-configuration",
      );
      if (!config) return;
      observer.disconnect();
      config.dataset.settings = JSON.stringify({
        callbackRoute: "/callback",
        ...JSON.parse(config.dataset.settings),
      });
    });
    observer.observe(document, { subtree: true, childList: true });
  });
  await page.goto(origin);
  await page.locator(".monaco-workbench").waitFor();
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  async function command(name) {
    await page.keyboard.press("F1");
    await input.fill(">Spook: " + name);
    const row = picker
      .locator(".monaco-list-row")
      .filter({ hasText: name })
      .first();
    await row.waitFor();
    await input.press("Enter");
  }
  async function waitFor(field, expected) {
    for (let i = 0; i < 100; i++) {
      if (home.counts[field] === expected) return;
      await delay(100);
    }
    throw new Error("Missing " + field);
  }
  const status = (name) =>
    page.locator(".statusbar-item").filter({ hasText: name }).first().waitFor();
  await command("Connect to Home Assistant");
  await page.getByPlaceholder("https://home.example.com").fill(home.url);
  await page.keyboard.press("Enter");
  await status("Test Home");
  await command("Reconnect to Home Assistant");
  await waitFor("handshake", 2);
  await status("Test Home");
  await command("Sign Out");
  await picker
    .locator(".monaco-list-row")
    .filter({ hasText: home.url })
    .first()
    .click();
  await waitFor("revoke", 1);
  await status("Spook: Disconnected");
  assert.deepEqual(home.counts, {
    authorize: 1,
    exchange: 1,
    refresh: 1,
    handshake: 2,
    revoke: 1,
  });
  console.log("Spook web authorization, reconnect and sign-out passed");
} finally {
  await browser?.close();
  server?.dispose();
  await home?.close();
  rmSync(root, { recursive: true, force: true });
}
