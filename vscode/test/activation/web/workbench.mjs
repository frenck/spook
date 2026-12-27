import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { open } from "@vscode/test-web";
import { chromium } from "playwright";

import { captureFailure } from "../failure.mjs";
import { runCommand } from "../palette.mjs";
import { commit, testRunnerDataDir } from "./version.mjs";

const origin = "http://localhost:19397";
export async function workbench(start, run, language) {
  const root = mkdtempSync(join(tmpdir(), "spook-sign-in-"));
  let browser, server, home, page;
  try {
    execFileSync("unzip", ["-q", "dist/spook.vsix", "extension/*", "-d", root]);
    server = await open({
      quality: "stable",
      testRunnerDataDir,
      commit,
      host: "localhost",
      port: 19397,
      browserType: "none",
      extensionPaths: [join(root, "extension")],
    });
    home = await start(root);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    page = await context.newPage();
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
          // The welcome page takes the focus once it is ready. That closes the
          // command or address prompt a test has just opened.
          configurationDefaults: { "workbench.startupEditor": "none" },
          ...JSON.parse(config.dataset.settings),
        });
      });
      observer.observe(document, { subtree: true, childList: true });
    });
    if (language) {
      // Supply the workbench language that a web language pack normally sets.
      await page.addInitScript((locale) => {
        globalThis._VSCODE_NLS_LANGUAGE = locale;
      }, language);
    }
    await page.goto(origin);
    await page.locator(".monaco-workbench").waitFor();
    const picker = page.locator(".quick-input-widget");
    async function command(name, prefix = "Spook: ") {
      await runCommand(page, prefix + name);
    }
    const status = (name) =>
      page
        .locator(".statusbar-item")
        .filter({ hasText: name })
        .first()
        .waitFor();
    await run({ home, page, command, status, picker });
  } catch (error) {
    await captureFailure(page, "web");
    throw error;
  } finally {
    await browser?.close();
    server?.dispose();
    await home?.close();
    rmSync(root, { recursive: true, force: true });
  }
}
