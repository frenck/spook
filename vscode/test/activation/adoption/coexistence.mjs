import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { install } from "../studio/install.mjs";
import { server } from "../studio/server.mjs";
import { checkFormatters } from "./formatters.mjs";
import { managedCoexistence } from "./managed.mjs";

const required = new Set([
  "redhat.vscode-yaml",
  "esbenp.prettier-vscode",
  "pkief.material-icon-theme",
  "usernamehw.errorlens",
  "esphome.esphome-vscode",
]);
const studio = "--studio-7.2.0";
if (process.argv.includes(studio)) {
  required.add("emilast.logfilehighlighter");
  required.add("lukas-tr.materialdesignicons-intellisense");
  required.add("oderwat.indent-rainbow");
}
assert.ok(
  process.env.SPOOK_CODE_SERVER_ROOT,
  "Set SPOOK_CODE_SERVER_ROOT to the standalone code-server directory.",
);
const directory = resolve(process.env.SPOOK_CODE_SERVER_ROOT);
const root = mkdtempSync(join(tmpdir(), "spook-coexist-"));
const profile = join(root, "profile"),
  folder = join(root, "project"),
  extensions = join(root, "extensions");
const settings = join(profile, "User/settings.json");
let initialSettings;
function checkIsolation() {
  const saved = (path) => readFileSync(join(folder, path), "utf8");
  assert.equal(
    saved("compose.yaml"),
    "services: { demo: { image: alpine } }\n",
  );
  assert.equal(saved("automations.yaml"), "[]\n");
  assert.equal(saved("duplicate.yaml"), "key: first\nkey: second\n");
  assert.equal(
    saved("esphome/porch-node.yaml"),
    "esphome:\n  name: porch-node\n",
  );
  assert.equal(existsSync(join(folder, ".vscode/settings.json")), false);
}
async function check(page) {
  await page.getByRole("button", { name: "Keep Offline", exact: true }).click();
  await checkFormatters(page);
  console.log("Formatters passed");
  const icon = await page
    .locator(".tab.active .file-icon")
    .first()
    .evaluate((el) => getComputedStyle(el, "::before").backgroundImage);
  assert.match(decodeURIComponent(icon), /material-icon-theme/i);
  console.log("Material Icon Theme rendered the YAML tab icon");
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  async function choose(label, command = false) {
    await page.keyboard.press(command ? "F1" : "ControlOrMeta+p");
    await input.fill((command ? ">" : "") + label);
    await picker
      .locator(".monaco-list-row:visible")
      .filter({ hasText: label })
      .first()
      .click();
    await picker.waitFor({ state: "hidden" });
  }
  await choose("porch-node.yaml");
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "ESPHome" })
    .first()
    .waitFor();
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "OTA" })
    .first()
    .waitFor();
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "porch-node" })
    .first()
    .click({ button: "right" });
  const menu = page.locator(".monaco-menu:visible");
  await menu.getByText("Paste", { exact: true }).first().waitFor();
  assert.equal(
    await menu.getByText("Copy YAML Path", { exact: true }).count(),
    0,
  );
  await page.keyboard.press("Escape");
  console.log("ESPHome owns firmware covered by a directory include");
  await choose("configuration.yaml");
  await page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "automations.yaml" })
    .first()
    .click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("script: !include missing.yaml");
  async function expectMessage(fragment, pattern) {
    let messages;
    // Both renderers debounce diagnostics. Require a single stable decoration.
    for (let attempt = 0, matches = 0; attempt < 40; attempt++) {
      await delay(100);
      messages = await page.evaluate(
        (text) =>
          Array.from(
            document.querySelectorAll(".monaco-editor .view-line span"),
          )
            .flatMap((el) =>
              ["::before", "::after"].map(
                (p) => getComputedStyle(el, p).content,
              ),
            )
            .filter((t) => t.includes(text)),
        fragment,
      );
      matches =
        messages.length === 1 && pattern.test(messages[0]) ? matches + 1 : 0;
      if (matches === 6) return;
    }
    assert.fail(
      "Expected one " +
        pattern +
        " decoration, saw " +
        JSON.stringify(messages),
    );
  }
  await expectMessage("Include target", /Lens Spook/);
  checkIsolation();
  assert.equal(readFileSync(settings, "utf8"), initialSettings);
  await choose("Error Lens: Toggle Inline Message", true);
  await expectMessage("Include target", /(Warning|Error) · Include target/);
  await choose("Error Lens: Toggle Inline Message", true);
  await expectMessage("Include target", /Lens Spook/);
  console.log(
    "One inline diagnostic before, during and after disabling Error Lens messages",
  );
  await choose("duplicate.yaml");
  await expectMessage("unique", /Lens YAML/);
  console.log("Red Hat YAML reported the duplicate key through Error Lens");
}
let browser;
try {
  mkdirSync(join(profile, "User"), { recursive: true });
  mkdirSync(join(profile, ".esphome-language-server", "2025.4.0"), {
    recursive: true,
  });
  mkdirSync(join(folder, "esphome"), { recursive: true });
  const managed = process.argv.includes("--managed");
  const companions = new Map();
  for (const path of process.argv
    .slice(2)
    .filter((arg) => arg !== "--managed" && arg !== studio)) {
    const m = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
    const id = (m.publisher + "." + m.name).toLowerCase();
    assert.ok(required.delete(id), "Unexpected extension " + id);
    const name = id + "-" + m.version;
    companions.set(id, name);
    cpSync(path, join(extensions, name), { recursive: true });
    console.log(id, m.version);
  }
  assert.equal(
    required.size,
    0,
    "Missing extensions: " + [...required].join(", "),
  );
  writeFileSync(
    settings,
    JSON.stringify({
      "workbench.startupEditor": "none",
      "editor.renderWhitespace": "none",
      "files.autoSave": "off",
      "extensions.autoUpdate": "off",
      "files.associations": {
        "*.yaml": "yaml",
        "**/esphome/*.yaml": "esphome",
      },
      "[yaml]": {
        "editor.defaultFormatter": "esbenp.prettier-vscode",
        "editor.formatOnSave": false,
      },
      "prettier.bracketSpacing": true,
      "workbench.iconTheme": "material-icon-theme",
      "yaml.schemaStore.enable": false,
      "redhat.telemetry.enabled": false,
      "esphome.validator": "local",
      "errorLens.messageTemplate": "Lens $source $message",
    }),
  );
  initialSettings = readFileSync(settings, "utf8");
  writeFileSync(
    join(folder, "configuration.yaml"),
    "automation:   !include automations.yaml\nhomeassistant:\n  packages: !include_dir_named esphome\n",
  );
  writeFileSync(join(folder, "automations.yaml"), "[]\n");
  writeFileSync(join(folder, "duplicate.yaml"), "key: first\nkey: second\n");
  writeFileSync(
    join(folder, "compose.yaml"),
    "services: {demo: {image: alpine}}\n",
  );
  writeFileSync(
    join(folder, "esphome/porch-node.yaml"),
    "esphome:\n  name: porch-node\n",
  );
  install(
    join(directory, "bin/code-server"),
    profile,
    extensions,
    "dist/spook.vsix",
  );
  browser = await chromium.launch();
  await server({
    directory,
    root,
    profile,
    extensions,
    folder,
    browser,
    check,
  });
  checkIsolation();
  // Error Lens writes this global preference when explicitly toggled. It
  // may leave the default enabled value in the file after the second toggle.
  const preferences = (text) => ({
    "errorLens.messageEnabled": true,
    ...JSON.parse(text),
  });
  assert.deepEqual(
    preferences(readFileSync(settings, "utf8")),
    preferences(initialSettings),
  );
  console.log(
    "Formatter settings, unrelated YAML and companion files stayed isolated",
  );
  if (managed)
    await managedCoexistence({
      directory,
      root,
      profile,
      extensions,
      companions,
      browser,
    });
} finally {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
}
