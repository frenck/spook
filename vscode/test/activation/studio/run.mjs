import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { chromium } from "playwright";

import { checkIntegration } from "../adoption/actions.mjs";
import { installIntegration } from "../adoption/integration.mjs";
import { checkListing } from "../adoption/listing.mjs";
import {
  checkMixed,
  checkSecretLogs,
  installMixed,
} from "../adoption/mixed.mjs";
import { checkDraftPair, installDraftPair } from "../adoption/two-drafts.mjs";
import { checkUpgrade } from "../adoption/upgrade.mjs";
import { checkDebugger } from "../debug/studio.mjs";
import { checkBlueprint } from "../hallway/blueprint.mjs";
import { installBlueprint } from "../hallway/blueprint-home.mjs";
import { checkComparedInputs } from "../hallway/compare-inputs.mjs";
import { checkFindEntity } from "../hallway/find-entity.mjs";
import { checkHallway } from "../hallway/hallway.mjs";
import { installHallway } from "../hallway/hallway-fixture.mjs";
import { checkMovieNight } from "../hallway/movie-night.mjs";
import { reportHost } from "../host-report.mjs";
import { runCommand } from "../palette.mjs";
import { assistant } from "../web/home/assistant.mjs";
import { checkAccessibleChecks } from "./accessibility.mjs";
import { checkAutoSave } from "./auto-save.mjs";
import {
  checkAutomationDefinition,
  installAutomationDefinition,
} from "./automation-definition.mjs";
import {
  checkBlueprintInputs,
  installBlueprintInputs,
} from "./blueprint-inputs.mjs";
import { checkDetails, checkStudioSignIn } from "./browse.mjs";
import {
  checkCatalog,
  checkLinkedCatalog,
  installCatalog,
} from "./catalog.mjs";
import { checkCleanup } from "./cleanup.mjs";
import { checkCompeting } from "./competing.mjs";
import { checkDiagnostics } from "./diagnostics.mjs";
import { checkRename, restoreRename, seedRename } from "./entity-rename.mjs";
import { checkGit } from "./git.mjs";
import { asSupervisor, checkHandoff, installStudioApp } from "./handoff.mjs";
import { checkIconPages } from "./icon-pages.mjs";
import { install } from "./install.mjs";
import { checkLateReply } from "./late-reply.mjs";
import { checkLayout, layoutKeys } from "./layout.mjs";
import { checkLegacyUpgrade } from "./legacy.mjs";
import {
  checkLinkedDashboard,
  installLinkedDashboard,
} from "./linked-dashboard.mjs";
import {
  checkLinkedReferences,
  openLinkedFolder,
} from "./linked-references.mjs";
import { checkLive } from "./live.mjs";
import { checkLostReply } from "./lost-reply.mjs";
import { checkManagedEditor } from "./managed-editor.mjs";
import { checkMount } from "./mount.mjs";
import { checkNested, installNested } from "./nested.mjs";
import { checkNewLines } from "./new-lines.mjs";
import { offline } from "./offline.mjs";
import { checkOptionalObserver } from "./optional-observer.mjs";
import {
  checkDashboardOutline,
  installDashboardOutline,
} from "./outline-dashboard.mjs";
import { checkIntegrationRestart, checkPair } from "./pair.mjs";
import { checkPaste } from "./paste.mjs";
import { checkRestart } from "./recovery.mjs";
import { checkRequiredInputs } from "./required-inputs.mjs";
import { checkRevert } from "./revert.mjs";
import { checkRuns } from "./runs.mjs";
import { checkScriptBack, installScriptBack } from "./script-back.mjs";
import { checkScriptDefault } from "./script-default.mjs";
import { checkFileScript, installFileScript } from "./script-definition.mjs";
import { checkScriptDiagnostics } from "./script-diagnostics.mjs";
import { checkScriptLaunch, installScriptLaunch } from "./script-launch.mjs";
import { checkScriptReferences } from "./script-references.mjs";
import { checkScriptSelector } from "./script-selector.mjs";
import { checkSentences, installSentences } from "./sentences.mjs";
import { server } from "./server.mjs";
import { checkOrganize, checkWelcome } from "./sidebar-review.mjs";
import { checkSmartYaml } from "./smart-yaml.mjs";
import { checkStateFix } from "./state-fix.mjs";
import { checkTranslated } from "./translated.mjs";
import { checkEditors } from "./two-editors.mjs";
import { checkUnlinkedSources } from "./unlinked-sources.mjs";
import { checkUnrelated } from "./unrelated.mjs";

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
  // Shows on the line which triggers listen, for the checks that follow them.
  "spook.live.feedback": "all",
  "spook.typing.addFloat": true,
};

let installed;
function run(browser, check, home, folder = project, integration, port) {
  return server({
    directory,
    port,
    root,
    profile,
    extensions,
    folder,
    browser,
    check,
    home,
    integration,
    installed,
    journal,
  });
}

async function managed(page, home, rollback = false) {
  await page
    .locator(".statusbar-item")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  console.log("Connected automatically to the disposable home");
  if (!rollback) {
    await checkStudioSignIn(page);
    await checkDetails(page);
    await checkFindEntity(page, home);
    await checkUnlinkedSources(page, home, join(root, "home"));
    await checkLive(page);
    await checkScriptDefault(page);
    await checkScriptLaunch(page);
    await checkAutomationDefinition(page);
    await checkFileScript(page);
    await checkMixed(page, project, home);
    await checkLinkedDashboard(page, home);
    await checkIntegration(page, home);
    console.log("Linked file checks followed the cursor and stopped");
    await checkDiagnostics(page, join(root, "home/configuration.yaml"));
  }
  const picker = page.locator(".quick-input-widget");
  await runCommand(page, "Spook: Open Automation");
  const rows = picker.locator(".monaco-list-row:visible");
  const open = () => rows.filter({ hasText: "Browser smoke" }).first().click();
  if (rollback) {
    await open();
    await page
      .locator(".monaco-editor .view-line:visible")
      .filter({ hasText: "From Home Assistant after reconnect" })
      .first()
      .waitFor();
    return;
  }
  await checkOptionalObserver(page, home, journal, open);
  await checkCompeting(page, home);
  await checkManagedEditor(page, home);
  await checkPaste(page);
  await checkRequiredInputs(page);
  await checkNewLines(page);
  await checkSmartYaml(page);
  await checkCleanup(page, home);
  await checkRuns(page, home);
  await checkComparedInputs(page, home);
  await checkBlueprint(page, home);
  await checkMovieNight(page, home);
  await checkHallway(page, home);
  await checkLinkedCatalog(page, journal);
  await checkDraftPair(page, home);
  await checkDashboardOutline(page);
}

let browser, home;
try {
  mkdirSync(project);
  mkdirSync(join(project, "scripts"));
  writeFileSync(join(project, "shared-steps.yaml"), "- delay: [1}\n");
  for (const script of ["morning", "evening"])
    writeFileSync(
      join(project, "scripts", script + ".yaml"),
      "sequence: !include ../shared-steps.yaml\n",
    );
  writeFileSync(
    join(project, "scripts", "example.yaml"),
    `fields:
  lamp:
    selector:
      entity:
        filter:
          domain: light
    default: 'light.hal'
sequence: []
`,
  );
  writeFileSync(
    join(project, "scripts", "welcome.yaml"),
    "fields:\n  room:\n    name: Greeting location\n    selector:\n      number:\n        min: 0\n        max: 100\n        mode: box\n  greeting:\n    name: Greeting style\n    selector:\n      select:\n        options: [casual, formal]\nsequence: []\n",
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
template: !include porch-template.yaml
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
    join(project, "porch-template.yaml"),
    '- sensor:\n    - name: Porch temperature\n      state: "{{ 18 }}"\n',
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
        show_state: 'f' # keep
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
  use("dist/spook.vsix");
  const testedVersion = installed;
  browser = await chromium.launch();
  if (process.env.SPOOK_LEGACY_ZIP) {
    await checkLegacyUpgrade(
      { directory, root, extensions, browser, installed, preferences },
      process.env.SPOOK_LEGACY_ZIP,
    );
  }
  const empty = join(root, "empty");
  mkdirSync(empty);
  await run(browser, checkWelcome, undefined, empty);
  await run(browser, (page) => checkListing(page, installed), undefined, empty);
  console.log(
    "Verified the installed Spook listing, version, icon, release notes link and four walkthrough steps",
  );
  const repository = join(root, "repository");
  installNested(repository);
  await run(browser, checkNested, undefined, repository);
  await checkGit(root, browser, run);
  await checkMount(root, browser, run);
  installMixed(project);
  installCatalog(project);
  installScriptBack(project);
  writeFileSync(
    join(project, "scripts", "expand_lights.yaml"),
    `sequence:
  - variables:
      lamps: "{{ expand(['light.hallway', 'light.']) }}"
`,
  );
  writeFileSync(
    join(project, "packages", "illuminance.yaml"),
    "input_number:\n  hallway_lux:\n    name: Hallway illuminance\n    min: 0\n    max: 1000\n",
  );
  installSentences(project);
  installBlueprintInputs(project);
  await run(browser, async (page) => {
    await page
      .getByRole("button", { name: "Keep Offline", exact: true })
      .click();
    await checkCatalog(page);
    await checkRevert(page);
    await checkSentences(page);
    await checkBlueprintInputs(page);
    await checkScriptSelector(page);
    await checkScriptDiagnostics(page);
    await checkScriptReferences(page);
    await checkScriptBack(page);
    await offline(page);
  });
  assert.equal(
    readFileSync(join(project, "shared-steps.yaml"), "utf8").trim(),
    "- delay: 1",
  );
  const formatted = source.replace("alias:   ", "alias: ");
  assert.equal(readFileSync(file, "utf8"), formatted);
  console.log("Offline YAML navigation, formatting and save passed");
  installDashboardOutline(project);
  installScriptLaunch(project);
  installAutomationDefinition(project);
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
      id: sunset
  conditions:
    - condition: trigger
      id: sunset
  actions:
    - action: light.turn_on
      target:
        entity_id: [light.hallway, "{{ extra_light }}"]
`;
  writeFileSync(file, linked);
  home = await assistant(root, (config) => {
    installHallway(config);
    installLinkedDashboard(config);
    installBlueprint(config);
    installIntegration(config);
    installDraftPair(config);
    installFileScript(config);
    installStudioApp(config);
    appendFileSync(
      join(config, "configuration.yaml"),
      `
history:
automation yard:
  - id: "yard_file_check"
    alias: Yard file check
    triggers:
      - trigger: event
        event_type: spook_test_yard
    actions: []
`,
    );
  });
  writeFileSync(
    join(project, "packages", "customizations.yaml"),
    "homeassistant:\n  customize:\n    'light.hal':\n      friendly_name: Entry lamp\n      icon: mdi:lamp\n",
  );
  const accessibleProfile = join(root, "accessible-profile");
  mkdirSync(join(accessibleProfile, "User"), { recursive: true });
  writeFileSync(
    join(accessibleProfile, "User/settings.json"),
    JSON.stringify({
      ...preferences,
      "editor.accessibilitySupport": "on",
      "workbench.colorTheme": "Default High Contrast",
      "workbench.reduceMotion": "on",
    }),
  );
  await server({
    directory,
    root,
    profile: accessibleProfile,
    extensions,
    folder: project,
    browser,
    async check(page) {
      await checkAccessibleChecks(page);
      await checkIconPages(page);
    },
    home,
    installed,
  });
  await checkTranslated({
    directory,
    root,
    extensions,
    folder: project,
    browser,
    home,
    installed,
    preferences,
  });
  const referenceProfile = join(root, "reference-profile");
  mkdirSync(join(referenceProfile, "User"), { recursive: true });
  writeFileSync(
    join(referenceProfile, "User/settings.json"),
    JSON.stringify(preferences),
  );
  writeFileSync(
    join(referenceProfile, "User/keybindings.json"),
    JSON.stringify(layoutKeys),
  );
  await seedRename(home, project);
  await server({
    directory,
    root,
    profile: referenceProfile,
    extensions,
    folder: project,
    browser,
    check: async (page) => {
      await openLinkedFolder(page);
      await checkOrganize(page, home);
      await checkLinkedReferences(page);
      await checkRename(page);
      await checkStateFix(page);
      await checkDebugger(page, home);
      await checkLayout(page);
    },
    home,
    installed,
  });
  await restoreRename(home);
  const unrelated = join(root, "unrelated");
  mkdirSync(unrelated);
  // Zigbee2MQTT also has a configuration.yaml and Home Assistant discovery.
  writeFileSync(
    join(unrelated, "configuration.yaml"),
    `services: {}
homeassistant: {enabled: true}
mqtt:
  server: mqtt://127.0.0.1
`,
  );
  await server({
    directory,
    root,
    profile,
    extensions,
    folder: unrelated,
    browser,
    check: checkUnrelated,
    home,
    installed,
    traffic: join(root, "unrelated-traffic"),
    expectNoTraffic: true,
  });
  console.log(
    "Unrelated configuration.yaml triggered no Studio traffic or link prompt",
  );
  await run(browser, (page) => managed(page, home), home);
  checkSecretLogs(profile, home.token);
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), preferences);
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
      await checkLateReply(page, home, journal);
      for (const kind of ["Automation", "Script", "Dashboard"])
        await checkLostReply(page, home, journal, kind);
    },
    home,
  );
  await checkRestart(
    (context, check, folder, port, target = home) =>
      run(context, check, target, folder, undefined, port),
    browser,
    home,
    journal,
  );
  writeFileSync(settings, JSON.stringify(preferences));
  await run(
    browser,
    (page) => checkHandoff(page, home),
    await asSupervisor(home),
  );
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
        async (page) => {
          await checkPair(page, priorHome, "Original", "New extension");
          await checkIntegrationRestart(
            page,
            priorHome,
            join(root, "negotiated.jsonl"),
            previousZip,
            priorVersion,
            installed,
          );
        },
        priorHome,
        alt,
        [priorVersion, installed, priorVersion],
      );
    } finally {
      await priorHome.close();
    }
  }
  if (previous) {
    await checkUpgrade({
      browser,
      directory,
      root: join(root, "upgrade"),
      previous,
      preferences,
    });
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
  if (process.env.GITHUB_STEP_SUMMARY) {
    const versionAt = (path) =>
      JSON.parse(readFileSync(join(directory, path, "package.json"), "utf8"))
        .version;
    reportHost(
      "Studio Code Server",
      testedVersion,
      versionAt("lib/vscode"),
      versionAt("."),
    );
  }
  console.log("Studio Code Server checks passed");
} finally {
  await browser?.close();
  await home?.close();
  rmSync(root, { recursive: true, force: true });
}
