import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assistant } from "../web/home/assistant.mjs";
import { checkPair } from "./pair.mjs";
import { server } from "./server.mjs";

// The last pre-editor release has no spook/editor handshake or matching VSIX.
// Check its published digest before extracting or loading the integration.
export async function checkLegacyUpgrade(options, zip) {
  assert.equal(
    createHash("sha256").update(readFileSync(zip)).digest("hex"),
    "6d48534ebe3b2ac0c4ea86effbda1ee646a2a32034b38cef57e44cc1a5c14809",
    "Expected the original Spook 6.1.0 release ZIP",
  );
  const root = join(options.root, "legacy");
  const folder = join(root, "workspace");
  const profile = join(root, "profile");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "configuration.yaml");
  const original = "homeassistant:\n  name: Test Home\n";
  writeFileSync(file, original);
  mkdirSync(join(profile, "User"), { recursive: true });
  writeFileSync(
    join(profile, "User/settings.json"),
    JSON.stringify(options.preferences),
  );
  const home = await assistant(join(root, "legacy-home"), undefined, zip);
  try {
    await server({
      ...options,
      root,
      folder,
      profile,
      home,
      async check(page) {
        const warning = page.getByText(
          /Spook is running but the editor is unavailable\. Check for an update or reload the integration\./,
        );
        await warning.first().waitFor();
        assert.equal(existsSync(join(root, "negotiated.jsonl")), false);
        assert.equal(await home.read("Automation"), "Original");
        const picker = page.locator(".quick-input-widget");
        await page.keyboard.press("ControlOrMeta+p");
        await picker.locator("input").first().fill("configuration.yaml");
        await picker
          .locator(".monaco-list-row:visible")
          .filter({ hasText: "configuration.yaml" })
          .first()
          .click();
        const lines = page.locator(".monaco-editor .view-line:visible");
        await lines.filter({ hasText: "name: Test Home" }).first().click();
        await page.keyboard.press("End");
        await page.keyboard.insertText(" pending");
        const pending = lines
          .filter({ hasText: "name: Test Home pending" })
          .first();
        await pending.waitFor();
        await page.locator(".tab.active.dirty").waitFor();
        await home.restart("dist/spook.zip");
        // The original toast can disappear while Home Assistant restarts.
        await page.keyboard.press("F1");
        await picker
          .locator("input")
          .first()
          .fill(">Notifications: Show Notifications");
        await picker
          .locator(".monaco-list-row:visible")
          .filter({ hasText: "Show Notifications" })
          .first()
          .click();
        await page
          .getByRole("button", { name: "Retry Connection", exact: true })
          .first()
          .click();
        await page
          .locator(".statusbar-item:visible")
          .filter({ hasText: "Test Home" })
          .first()
          .waitFor();
        await pending.waitFor();
        await page.locator(".tab.active.dirty").waitFor();
        assert.equal(readFileSync(file, "utf8"), original);
        await pending.click();
        await page.keyboard.press("ControlOrMeta+z");
        await pending.waitFor({ state: "hidden" });
        await lines
          .filter({ hasText: /^\s*name:\s+Test\s+Home$/ })
          .first()
          .waitFor();
        await page.locator(".tab.active:not(.dirty)").waitFor();
        await checkPair(page, home, "Original", "After integration upgrade");
      },
    });
    console.log(
      "Upgraded Spook 6.1.0 in place and saved after Retry Connection",
    );
  } finally {
    await home.close();
  }
}
