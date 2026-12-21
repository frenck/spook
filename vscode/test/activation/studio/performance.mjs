import { checkHeap } from "../budgets.ts";
import assert from "node:assert/strict";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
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

// Exercise the actual target domain rather than padding unrelated registry
// entries. The extra template lights neither poll nor control any devices.
const extraLights = 512;
const load = process.env.SPOOK_STUDIO_LOAD;
if (load) assert.ok(["quiet", "busy"].includes(load));
function installWorkload(config) {
  installHallway(config);
  if (load === "busy") {
    const component = join(config, "custom_components", "studio_traffic");
    mkdirSync(component, { recursive: true });
    writeFileSync(
      join(component, "manifest.json"),
      JSON.stringify({
        domain: "studio_traffic",
        name: "Studio load fixture",
        version: "1.0.0",
        documentation: "https://example.test/",
        codeowners: [],
      }),
    );
    writeFileSync(
      join(component, "__init__.py"),
      `from homeassistant.core import callback

async def async_setup(hass, config):
    count = 0

    @callback
    def update():
        nonlocal count
        for _ in range(40):
            hass.states.async_set(f"sensor.traffic_{count % 200}", str(count))
            count += 1
        hass.loop.call_later(0.02, update)

    update()
    return True
`,
    );
    appendFileSync(join(config, "configuration.yaml"), "\nstudio_traffic:\n");
  }
  const lights = Array.from(
    { length: extraLights },
    (_, i) =>
      `      - name: Studio fixture ${i}
        default_entity_id: light.studio_fixture_${i}
        unique_id: studio_fixture_${i}
        turn_on: [{stop: Done}]
        turn_off: [{stop: Done}]`,
  );
  appendFileSync(
    join(config, "configuration.yaml"),
    "\ntemplate performance:\n  - light:\n" + lights.join("\n") + "\n",
  );
}

async function verifyWorkload(home) {
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(home.url + "/api/states", {
    headers: { Authorization: "Bearer " + home.token },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  const states = await response.json();
  const lights = new Set(
    states
      .map(({ entity_id }) => entity_id)
      .filter((id) => id.startsWith("light.")),
  );
  assert.ok(lights.has("light.hallway") && lights.has("light.movie_room"));
  for (let i = 0; i < extraLights; i++)
    assert.ok(
      lights.has("light.studio_fixture_" + i),
      "Missing performance fixture light " + i,
    );
  return lights.size;
}

const cpuDirectory = process.env.SPOOK_PROFILE_CPU;
async function profilePhase(traffic, label, stop = false) {
  if (!cpuDirectory) return;
  const file = traffic + ".cpu";
  const prefix = file + "." + label;
  writeFileSync(file, stop ? "stop" : label);
  const marker = prefix + (stop ? ".json" : ".started");
  for (let i = 0; i < 200 && !existsSync(marker); i++) await delay(25);
  assert.ok(existsSync(marker), "No extension host response for " + marker);
  if (!stop) return;
  const cpu = JSON.parse(readFileSync(marker, "utf8"));
  console.log(label, "extension host CPU (microseconds)", cpu);
  copyFileSync(
    prefix + ".cpuprofile",
    join(cpuDirectory, label + ".cpuprofile"),
  );
}

async function measure(page, root, traffic, lightCount, home) {
  const count = () => statSync(traffic).size;
  const results = { lightCount };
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
  if (load) {
    await keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">Home Assistant: Focus on Home View");
    await rows.filter({ hasText: "Focus on Home View" }).first().click();
    await page
      .getByRole("treeitem", { name: /^Automations\b/ })
      .first()
      .waitFor();
    await delay(1500);
  }
  async function counter() {
    if (load !== "busy") return 0;
    const response = await fetch(home.url + "/api/states/sensor.traffic_0", {
      headers: { Authorization: "Bearer " + home.token },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    assert.ok(response.ok);
    return Number((await response.json()).state);
  }
  const initialCounter = await counter();
  const loadStart = performance.now();
  await profilePhase(traffic, "editing");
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
  let warmStart;
  for (let i = 0; i < 6; i++) {
    if (i === 1) warmStart = count();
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
    const elapsed = Math.round(performance.now() - start);
    if (i === 0) results.firstCompletionMs = elapsed;
    else samples.push(elapsed);
    await keyboard.press("Escape");
    await option.waitFor({ state: "hidden" });
  }
  assert.equal(samples.length, 5);
  results.completionMs = samples;
  results.medianCompletionMs = [...samples].sort((a, b) => a - b)[2];
  results.warmFrames = count() - warmStart;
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
  await profilePhase(traffic, "editing", true);
  await delay(1500);
  await profilePhase(traffic, "idle");
  const initial = count();
  assert.ok(
    initial > 0,
    "Expected outbound WebSocket traffic while opening the script",
  );
  const idle = performance.now();
  await delay(5000);
  results.idleMs = Math.round(performance.now() - idle);
  results.idleFrames = count() - initial;
  await profilePhase(traffic, "idle", true);
  if (load) {
    const changes = (await counter()) - initialCounter;
    assert.ok(load !== "busy" || changes > 0);
    console.log(
      "Studio sidebar",
      load,
      "changes/s",
      Math.round((changes * 1000) / (performance.now() - loadStart)),
    );
  }
  assert.equal(
    results.idleFrames,
    0,
    "Unexpected outbound traffic in the idle script",
  );
  const pairs = () =>
    readFileSync(join(root, "negotiated.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean).length;
  assert.equal(pairs(), 1);
  // Negotiation precedes get_config and account checks. Session switches
  // only once these succeed, then closes the previous connection.
  async function switched(n) {
    for (let i = 0; i < 500 && statSync(traffic + ".closed").size < n; i++)
      await delay(20);
    assert.equal(statSync(traffic + ".closed").size, n);
  }
  if (process.env.SPOOK_PROFILE_MEMORY === "1") {
    const sample = async (label) => {
      const file = traffic + ".sample";
      writeFileSync(file + ".request", String(label));
      renameSync(file + ".request", file);
      for (let i = 0; i < 150 && !existsSync(file + label); i++)
        await delay(100);
      assert.ok(existsSync(file + label), "Missing memory sample " + label);
      const result = JSON.parse(readFileSync(file + label, "utf8"));
      assert.equal(result.label, String(label));
      assert.equal(result.latestOpen, true, "The latest socket is not open");
      console.log("Studio extension host memory", {
        ...result,
        heapMiB: Math.round(result.heapMiB * 10) / 10,
      });
      return result;
    };
    // Keep the script open as a baseline while a second tab creates
    // and releases the hallway automation's live checks.
    const live = traffic + ".live";
    writeFileSync(live, "");
    const automation = line("below: 20");
    const tab = page
      .locator(".tab")
      .filter({ hasText: "hallway_lighting.yaml" });
    const waitForObservers = async (count) => {
      for (let i = 0; i < 200 && statSync(live).size < count; i++)
        await delay(50);
      assert.equal(statSync(live).size, count);
    };
    const baseline = await sample("tabs-0");
    for (let i = 0; i < 30; i++) {
      await command("Open Automation");
      await rows.filter({ hasText: "Hallway lighting" }).first().click();
      await tab.waitFor();
      await automation.waitFor();
      await waitForObservers(4 * i + 2);
      assert.match(readFileSync(live, "utf8").slice(-2), /^(TC|CT)$/);
      await keyboard.press("ControlOrMeta+w");
      await tab.waitFor({ state: "detached" });
      await automation.waitFor({ state: "hidden" });
      await target.waitFor();
      await waitForObservers(4 * i + 4);
      assert.ok(readFileSync(live, "utf8").endsWith("--"));
      if ((i + 1) % 10 === 0) await sample("tabs-" + (i + 1));
    }
    console.log("Released 30 pairs of trigger and condition subscriptions");
    await sample(0);
    for (let n = 1; n <= 30; n++) {
      await command("Reconnect to Home Assistant");
      await switched(n);
      await delay(350);
      if (n % 5 === 0) {
        await delay(1000);
        await sample(n);
      }
    }
    const settled = await sample("settled");
    assert.equal(pairs(), 31);
    checkHeap("Studio", baseline.heapMiB, settled.heapMiB);
    assert.equal(settled.created, 31);
    assert.equal(
      settled.reachable,
      1,
      "Old Home Assistant sockets remain reachable",
    );
    return;
  }
  const start = await command("Reconnect to Home Assistant");
  for (let i = 0; i < 300 && pairs() === 1; i++) await delay(20);
  assert.equal(pairs(), 2);
  results.reconnectMs = Math.round(performance.now() - start);
  await switched(1);
  writeFileSync(traffic + ".network", "slow");
  const slow = await command("Reconnect to Home Assistant");
  for (let i = 0; i < 500 && pairs() === 2; i++) await delay(20);
  assert.equal(pairs(), 3);
  results.slowReconnectMs = Math.round(performance.now() - slow);
  assert.ok(results.slowReconnectMs >= 150);
  await switched(2);
  await command("Open Automation");
  const hallway = rows.filter({ hasText: "Hallway lighting" }).first();
  await hallway.waitFor();
  const opening = performance.now();
  await hallway.click();
  await line("input_number.hallway_lux").waitFor();
  results.slowOpenMs = Math.round(performance.now() - opening);

  writeFileSync(traffic + ".network", "offline");
  writeFileSync(traffic + ".disconnect", "");
  for (let i = 0; i < 500 && !existsSync(traffic + ".offline"); i++)
    await delay(20);
  assert.ok(existsSync(traffic + ".offline"));
  await keyboard.press("ControlOrMeta+p");
  await picker.locator("input").first().fill("configuration.yaml");
  await rows.filter({ hasText: "configuration.yaml" }).first().click();
  await line("automations.yaml").click();
  await keyboard.press("End");
  for (const _ of " automations.yaml") await keyboard.press("ArrowLeft");
  const offline = performance.now();
  await keyboard.press("Control+Space");
  await page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "!include_dir_named" })
    .first()
    .waitFor();
  results.offlineCompletionMs = Math.round(performance.now() - offline);
  assert.equal(pairs(), 3);
  // Enforce measurement integrity, not machine-dependent latency budgets.
  for (const [name, metric] of Object.entries(results))
    for (const value of [metric].flat())
      assert.ok(Number.isSafeInteger(value) && value >= 0, "Invalid " + name);
  console.log("Studio measurements", JSON.stringify(results));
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
    "homeassistant:\n  name: Test Home\nautomation: !include automations.yaml\n",
  );
  writeFileSync(join(folder, "automations.yaml"), "[]\n");
  writeFileSync(traffic, "");
  if (cpuDirectory) writeFileSync(traffic + ".cpu", "");
  if (process.env.SPOOK_PROFILE_MEMORY === "1")
    writeFileSync(traffic + ".memory", "");
  writeFileSync(traffic + ".network", "normal");
  writeFileSync(traffic + ".closed", "");
  const installed = install(
    join(directory, "bin/code-server"),
    profile,
    extensions,
    "dist/spook.vsix",
  );
  home = await assistant(root, installWorkload);
  const lightCount = await verifyWorkload(home);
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
    check: (page) => measure(page, root, traffic, lightCount, home),
  });
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await home?.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}
