import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assistant } from "../web/home/assistant.mjs";
import { install } from "../studio/install.mjs";
import { server } from "../studio/server.mjs";
import { checkFormatters } from "./formatters.mjs";

async function checkDraft(page, redhat) {
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await checkFormatters(page);
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  async function command(name) {
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + name);
    await rows
      .filter({ hasText: name.split(": ").at(-1) })
      .first()
      .click();
  }
  await command("Spook: Open Automation");
  await rows.filter({ hasText: "Browser smoke" }).first().click();
  const original = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "Original" })
    .first();
  await original.click();
  // Check ordinary formatting availability without changing the configured
  // formatter or asking another extension to rewrite the managed draft.
  await page.keyboard.press("F1");
  await picker.locator("input").first().fill(">Format Document");
  await rows.getByText("Format Document", { exact: true }).first().waitFor();
  await page.keyboard.press("Escape");
  await original.click();
  await command("Copy Line Down");
  await page.locator(".tab.active.dirty").waitFor();
  await page.keyboard.press("ControlOrMeta+Shift+m");
  // Error Lens can collapse diagnostics on the same line. Count the actual
  // Problems rows after both YAML providers have had time to publish.
  const duplicates = page
    .locator(".markers-panel .monaco-list-row:visible")
    .filter({ hasText: /Map keys must be unique/i });
  await duplicates.first().waitFor();
  await delay(1200);
  assert.equal(
    await duplicates.count(),
    1,
    "Expected one duplicate key diagnostic",
  );
  const source = (
    await duplicates.locator(".marker-source").first().innerText()
  ).trim();
  assert.match(source, redhat ? /^(Spook|YAML)$/ : /^Spook$/);
  await original.click();
  await page.keyboard.press("ControlOrMeta+z");
  await duplicates.waitFor({ state: "hidden" });
  await page.locator(".tab.active:not(.dirty)").waitFor();
  console.log(
    "Managed duplicate reported once by",
    source,
    redhat ? "with Red Hat YAML" : "without Red Hat YAML",
  );
}

export async function managedCoexistence({
  directory,
  root,
  profile,
  extensions,
  companions,
  browser,
}) {
  const home = await assistant(root);
  try {
    assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    for (const redhat of [true, false]) {
      const run = join(root, redhat ? "with-yaml" : "without-yaml");
      const user = join(run, "profile");
      const addons = join(run, "extensions");
      const folder = join(run, "project");
      mkdirSync(join(user, "User"), { recursive: true });
      mkdirSync(join(user, ".esphome-language-server", "2025.4.0"), {
        recursive: true,
      });
      mkdirSync(folder);
      const settings = readFileSync(join(profile, "User/settings.json"));
      writeFileSync(join(user, "User/settings.json"), settings);
      for (const [id, name] of companions) {
        if (!redhat && id === "redhat.vscode-yaml") continue;
        cpSync(join(extensions, name), join(addons, name), { recursive: true });
      }
      writeFileSync(
        join(folder, "configuration.yaml"),
        "automation:   !include automations.yaml\n",
      );
      writeFileSync(join(folder, "automations.yaml"), "[]\n");
      writeFileSync(
        join(folder, "compose.yaml"),
        "services: {demo: {image: alpine}}\n",
      );
      const installed = install(
        join(directory, "bin/code-server"),
        user,
        addons,
        "dist/spook.vsix",
      );
      await server({
        directory,
        root: run,
        profile: user,
        extensions: addons,
        folder,
        browser,
        installed,
        home,
        check: (page) => checkDraft(page, redhat),
      });
      assert.equal(await home.read("Automation"), "Original");
      assert.deepEqual(
        readFileSync(join(user, "User/settings.json")),
        settings,
      );
    }
  } finally {
    await home.close();
  }
}
