import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { installHallway } from "../hallway/hallway-fixture.mjs";
import { assistant } from "../web/home/assistant.mjs";
import { install } from "./install.mjs";
import { server } from "./server.mjs";

async function measure(page, root, traffic) {
  const count = () => statSync(traffic).size;
  const results = {};
  const picker = page.locator(".quick-input-widget");
  const rows = picker.locator(".monaco-list-row:visible");
  const line = (text) =>
    page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText: text })
      .first();
  const keyboard = page.keyboard;
  const command = async (name) => {
    await keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">Spook: " + name);
    const item = rows.filter({ hasText: name }).first();
    await item.waitFor();
    const start = performance.now();
    await item.click();
    return start;
  };
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await command("Open Script");
  const file = rows.filter({ hasText: "Movie night" }).first();
  await file.waitFor();
  const open = performance.now();
  await file.click();
  const target = line("entity_id: light.hallway");
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".monaco-editor .view-line")).some(
      (row) =>
        row.offsetWidth && /entity_id:\s+light\.hallway/.test(row.textContent),
    ),
  );
  results.openMs = Math.round(performance.now() - open);
  console.log("First open", results.openMs);
  await target.click();
  await keyboard.press("End");
  for (const _ of "hallway") await keyboard.press("Shift+ArrowLeft");
  await keyboard.insertText("mo");
  const option = page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: /light\.movie_room(?![a-z0-9_])/ })
    .first();
  const samples = [];
  for (let i = 0; i < 6; i++) {
    const start = performance.now();
    await keyboard.press("Control+Space");
    await page.waitForFunction(() =>
      Array.from(
        document.querySelectorAll(".suggest-widget .monaco-list-row"),
      ).some(
        (row) =>
          row.offsetWidth &&
          /light\.movie_room(?![a-z0-9_])/.test(row.textContent),
      ),
    );
    if (i > 0) samples.push(Math.round(performance.now() - start));
    await keyboard.press("Escape");
    await option.waitFor({ state: "hidden" });
  }
  results.completionMs = samples;
  console.log("Warm completion", samples);
  await keyboard.press("ControlOrMeta+z");
  await target.waitFor();
  const error = page.locator(".monaco-editor .squiggly-error:visible").first();
  await error.waitFor({ state: "hidden" });
  await line("brightness_pct: 35").click();
  await keyboard.press("End");
  await keyboard.press("Enter");
  await keyboard.press("Shift+Home");
  const validation = performance.now();
  await keyboard.insertText("      zaphot: true");
  await page.waitForFunction(() => {
    const row = Array.from(
      document.querySelectorAll(".monaco-editor .view-line"),
    ).find((row) => row.offsetWidth && row.textContent.includes("zaphot"));
    if (!row) return false;
    const { top, bottom } = row.getBoundingClientRect();
    return Array.from(
      row.closest(".monaco-editor").querySelectorAll(".squiggly-error"),
    ).some((error) => {
      const rect = error.getBoundingClientRect();
      return rect.width > 0 && rect.top < bottom && rect.bottom > top;
    });
  });
  results.validationMs = Math.round(performance.now() - validation);
  console.log("Validation", results.validationMs);
  await keyboard.press("ControlOrMeta+Shift+k");
  await line("zaphot").waitFor({ state: "hidden" });
  await error.waitFor({ state: "hidden" });
  await delay(1500);
  const initial = count();
  assert.ok(
    initial > 0,
    "Expected outbound WebSocket traffic while opening the script",
  );
  await delay(5000);
  results.idleFrames = count() - initial;
  const pairs = () =>
    readFileSync(join(root, "negotiated.jsonl"), "utf8").trim().split("\n")
      .length;
  assert.equal(pairs(), 1);
  const start = await command("Reconnect to Home Assistant");
  for (let i = 0; i < 300 && pairs() === 1; i++) await delay(20);
  assert.equal(pairs(), 2);
  results.reconnectMs = Math.round(performance.now() - start);
  console.log("Studio measurements", JSON.stringify(results));
  assert.equal(
    results.idleFrames,
    0,
    "Unexpected outbound traffic in the idle script",
  );
}

assert.ok(
  process.env.SPOOK_CODE_SERVER_ROOT,
  "Set SPOOK_CODE_SERVER_ROOT to the standalone code-server directory",
);
const directory = resolve(process.env.SPOOK_CODE_SERVER_ROOT);
const root = mkdtempSync(join(tmpdir(), "spook-measure-"));
const folder = join(root, "configuration"),
  profile = join(root, "profile"),
  extensions = join(root, "extensions"),
  traffic = join(root, "traffic");
let browser, home;
try {
  mkdirSync(folder);
  mkdirSync(join(profile, "User"), { recursive: true });
  writeFileSync(
    join(profile, "User/settings.json"),
    JSON.stringify({
      "workbench.startupEditor": "none",
      "editor.renderWhitespace": "none",
      "files.autoSave": "off",
      "editor.quickSuggestions": false,
      "extensions.autoUpdate": false,
    }),
  );
  writeFileSync(
    join(folder, "configuration.yaml"),
    "homeassistant:\n  name: Test Home\n",
  );
  writeFileSync(traffic, "");
  const installed = install(
    join(directory, "bin/code-server"),
    profile,
    extensions,
    "dist/spook.vsix",
  );
  home = await assistant(root, installHallway);
  browser = await chromium.launch();
  await server({
    directory,
    root,
    profile,
    extensions,
    folder,
    home,
    installed,
    browser,
    traffic,
    check: (page) => measure(page, root, traffic),
  });
} finally {
  await browser?.close();
  await home?.close();
  rmSync(root, { recursive: true, force: true });
}
