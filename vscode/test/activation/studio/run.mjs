import { installBlueprint } from "../hallway/blueprint-home.mjs";
import { checkBlueprint } from "../hallway/blueprint.mjs";
import { checkMovieNight } from "../hallway/movie-night.mjs";
import { checkComparedInputs } from "../hallway/compare-inputs.mjs";
import { checkFindEntity } from "../hallway/find-entity.mjs";
import { checkPair } from "./pair.mjs";
import { checkMixed, installMixed } from "../adoption/mixed.mjs";
import { checkDraftPair, installDraftPair } from "../adoption/two-drafts.mjs";
import { checkIntegration } from "../adoption/actions.mjs";
import { installIntegration } from "../adoption/integration.mjs";
import { checkLostReply } from "./lost-reply.mjs";
import { checkEditors } from "./two-editors.mjs";
import { checkAutoSave } from "./auto-save.mjs";
import { checkHallway } from "../hallway/hallway.mjs";
import { installHallway } from "../hallway/hallway-fixture.mjs";
import { checkCompeting } from "./competing.mjs";
import { checkDiagnostics } from "./diagnostics.mjs";
import { checkRuns } from "./runs.mjs";
import { checkLive } from "./live.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { assistant, availablePort } from "../web/home/assistant.mjs";
import { offline } from "./offline.mjs";
import { install } from "./install.mjs";

if (!process.env.SPOOK_CODE_SERVER_ROOT)
  throw new Error(
    "Set SPOOK_CODE_SERVER_ROOT to the unpacked standalone code-server directory.",
  );
const directory = resolve(process.env.SPOOK_CODE_SERVER_ROOT);
const binary = join(directory, "bin/code-server");
const previousZip = process.env.SPOOK_PREVIOUS_ZIP;
const previous = process.env.SPOOK_PREVIOUS_VSIX;
const root = mkdtempSync(join(tmpdir(), "spook-studio-"));
const journal = join(root, "save-events");
const profile = join(root, "profile");
const extensions = join(root, "extensions");
const project = join(root, "config");
const file = join(project, "automations.yaml");
const settings = join(profile, "User/settings.json");
const preferences = {
  "workbench.startupEditor": "none",
  "editor.renderWhitespace": "none",
  "files.autoSave": "off",
  "extensions.autoUpdate": "off",
  "editor.fontSize": 15,
  "files.associations": { "*.yaml": "spook-yaml" },
  "[spook-yaml]": { "editor.defaultFormatter": "frenck.spook" },
};

let installed;
async function run(browser, check, home, folder = project, integration) {
  const pairLog = join(root, "negotiated.jsonl");
  rmSync(pairLog, { force: true });
  const origin = "http://127.0.0.1:" + (await availablePort());
  const password = randomBytes(32).toString("hex");
  const child = spawn(
    join(directory, "lib/node"),
    [
      ...(home
        ? ["--require", resolve("test/activation/studio/route.cjs")]
        : []),
      directory,
      "--bind-addr",
      new URL(origin).host,
      "--auth",
      "password",
      "--user-data-dir",
      profile,
      "--extensions-dir",
      extensions,
      "--disable-telemetry",
      "--disable-update-check",
      "--disable-proxy",
      "--disable-workspace-trust",
      folder,
    ],
    {
      stdio: "ignore",
      detached: true,
      env: {
        PATH: process.env.PATH,
        HOME: profile,
        CODE_SERVER_CONFIG: join(profile, "config.yaml"),
        PASSWORD: password,
        ...(home && {
          HASS_SERVER: "http://supervisor/core",
          HASS_TOKEN: home.token,
          SUPERVISOR_TOKEN: home.token,
          SPOOK_TEST_HOME: home.url,
          SPOOK_TEST_PAIR_LOG: pairLog,
          SPOOK_TEST_SAVE_JOURNAL: journal,
        }),
      },
    },
  );
  const stopped = once(child, "close").catch(() => {});
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  try {
    for (let i = 0; i < 150; i++) {
      if (!child.pid || child.exitCode !== null)
        throw new Error("code-server failed to start");
      if (
        (
          await fetch(origin + "/healthz", {
            signal: AbortSignal.timeout(1000),
          }).catch(() => undefined)
        )?.ok
      )
        break;
      await delay(100);
    }
    await page.goto(origin + "/?folder=" + encodeURIComponent(folder));
    const input = page.locator("input[type=password]");
    await input.fill(password);
    await input.press("Enter");
    await page.locator(".monaco-workbench").waitFor();
    await check(page);
    if (home) {
      const version =
        integration ??
        JSON.parse(readFileSync("dist/release.json", "utf8")).version;
      const records = readFileSync(pairLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      for (const row of records) {
        assert.equal(row.extension, installed);
        assert.equal(row.integration, version);
        assert.equal(row.protocol, 1);
      }
      console.log(
        "Verified protocol 1 with extension",
        installed,
        "and integration",
        version,
      );
    }
  } finally {
    await page.close();
    if (child.pid && child.exitCode === null && !child.signalCode) {
      process.kill(-child.pid, "SIGTERM");
    }
    await stopped;
  }
}

async function managed(page, home, rollback = false) {
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  console.log("Connected automatically to the disposable home");
  if (!rollback) {
    await checkFindEntity(page, home);
    await checkLive(page);
    await checkIntegration(page, home);
    console.log("Linked file checks followed the cursor and stopped");
    await checkDiagnostics(page, join(root, "home/configuration.yaml"));
  }
  const picker = page.locator(".quick-input-widget");
  await page.keyboard.press("F1");
  await picker.locator("input").first().fill(">Spook: Open Automation");
  const rows = picker.locator(".monaco-list-row:visible");
  await rows.filter({ hasText: "Open Automation" }).first().click();
  await rows.filter({ hasText: "Browser smoke" }).first().click();
  const lines = page.locator(".monaco-editor .view-line:visible");
  if (rollback) {
    await lines
      .filter({ hasText: "From Home Assistant after reconnect" })
      .first()
      .waitFor();
    return;
  }
  await lines.filter({ hasText: "Original" }).first().click();
  await page.keyboard.press("End");
  for (let i = 0; i < "Original".length; i++)
    await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.insertText("Studio update");
  await page.keyboard.press("ControlOrMeta+s");
  for (
    let i = 0;
    i < 60 && (await home.read("Automation")) !== "Studio update";
    i++
  )
    await delay(200);
  assert.equal(await home.read("Automation"), "Studio update");
  await checkCompeting(page, home);
  await checkRuns(page, home);
  await checkComparedInputs(page, home);
  await checkBlueprint(page, home);
  await checkMovieNight(page, home);
  await checkHallway(page, home);
  await checkMixed(page, project);
  await checkDraftPair(page, home);
}

let browser, home;
try {
  mkdirSync(project);
  mkdirSync(join(project, "scripts"));
  writeFileSync(
    join(project, "scripts", "welcome.yaml"),
    "fields:\n  room:\n    name: Greeting location\nsequence: []\n",
  );
  writeFileSync(
    join(project, "scripts", "arrival.yaml"),
    "sequence:\n  - action: script.welcome\n    data:\n      room: kitchen\n  - delay:\n      seconds: 5\n  - variables:\n      summary: \"{{ states('sensor.test_temperature') }}\"\n",
  );
  writeFileSync(
    join(project, "scripts", "prism.yaml"),
    "sequence:\n  - action: prism.pulse\n    data:\n      pattern: \n",
  );
  mkdirSync(join(profile, "User"), { recursive: true });
  writeFileSync(settings, JSON.stringify(preferences));
  writeFileSync(
    join(project, "configuration.yaml"),
    `homeassistant:
  name: Test Home
  elevation: 0
automation: !include automations.yaml
script: !include_dir_named scripts
lovelace:
  dashboards:
    entry-board:
      mode: yaml
      title: Entry
      filename: entry.yaml
    rooms-board:
      mode: yaml
      title: Rooms
      filename: rooms.yaml
`,
  );
  writeFileSync(
    join(project, "entry.yaml"),
    `views:
  - title: Entrance
    path: entrance
    cards:
      - type: button
        name: Open kitchen
        tap_action:
          action: navigate
          navigation_path: /rooms-board/kitchen
`,
  );
  writeFileSync(
    join(project, "rooms.yaml"),
    `views:
  - title: Lounge
    path: lounge
    cards: []
  - title: Kitchen lights
    path: kitchen
    cards: []
`,
  );
  const source = "- alias:   Studio test\n  triggers: []\n  actions: []\n";
  writeFileSync(file, source);
  function use(vsix) {
    installed = install(binary, profile, extensions, vsix);
    console.log("Installed Spook", installed);
    assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), preferences);
  }
  if (previous) use(previous);
  use("dist/spook.vsix");
  browser = await chromium.launch();
  installMixed(project);
  await run(browser, offline);
  const formatted = source.replace("alias:   ", "alias: ");
  assert.equal(readFileSync(file, "utf8"), formatted);
  console.log("Offline YAML navigation, formatting and save passed");
  const linked =
    formatted +
    `- alias: Morning check
  triggers:
    - trigger: time_pattern
      minutes: "/15"
  actions: []
- alias: Evening check
  triggers:
    - trigger: sun
      event: sunset
  actions: []
`;
  writeFileSync(file, linked);
  home = await assistant(root, (config) => {
    installHallway(config);
    installBlueprint(config);
    installIntegration(config);
    installDraftPair(config);
  });
  await run(browser, (page) => managed(page, home), home);
  writeFileSync(
    settings,
    JSON.stringify({
      ...preferences,
      "files.autoSave": "afterDelay",
      "files.autoSaveDelay": 200,
    }),
  );
  await run(
    browser,
    async (page) => {
      await page
        .locator(".statusbar-item")
        .filter({ hasText: "Test Home" })
        .first()
        .waitFor();
      await checkAutoSave(page, home);
      await checkEditors(page, home);
      await checkLostReply(page, home, journal);
    },
    home,
  );
  writeFileSync(settings, JSON.stringify(preferences));
  if (previousZip) {
    const older = join(root, "older-home");
    const alt = join(root, "alternate", "configuration");
    mkdirSync(alt, { recursive: true });
    writeFileSync(
      join(alt, "configuration.yaml"),
      "homeassistant:\n  name: Test Home\n",
    );
    const priorHome = await assistant(older, undefined, resolve(previousZip));
    try {
      const priorVersion = JSON.parse(
        readFileSync(
          join(older, "home/custom_components/spook/manifest.json"),
          "utf8",
        ),
      ).version;
      assert.notEqual(priorVersion, installed);
      await run(
        browser,
        (page) => checkPair(page, priorHome, "Original", "New extension"),
        priorHome,
        alt,
        priorVersion,
      );
    } finally {
      await priorHome.close();
    }
  }
  if (previous) {
    use(previous);
    await run(
      browser,
      async (page) => {
        await managed(page, home, true);
        await checkPair(
          page,
          home,
          "From Home Assistant after reconnect",
          "Older extension",
        );
      },
      home,
    );
    assert.equal(readFileSync(file, "utf8"), linked);
  }
  console.log("Studio Code Server checks passed");
} finally {
  await browser?.close();
  await home?.close();
  rmSync(root, { recursive: true, force: true });
}
