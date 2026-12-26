// Website examples from the packaged extension and a disposable Studio home.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { chromium } from "playwright";

import { names } from "../../../../documentation/screenshots/names.ts";
import { savePicture } from "../../../../documentation/screenshots/pictures.ts";
import { desktopWindow } from "../desktop-window.mjs";
import { installHallway } from "../hallway/hallway-fixture.mjs";
import { hallwayHome } from "../hallway/hallway-home.mjs";
import { runCommand } from "../palette.mjs";
import { assistant } from "../web/home/assistant.mjs";
import { withSocket } from "../web/home/dashboard.mjs";
import { install } from "./install.mjs";
import { shots } from "./screenshot-names.mjs";
import { server } from "./server.mjs";

const directory = resolve(process.env.SPOOK_CODE_SERVER_ROOT);
const locales = {
  en: "en",
  de: "de",
  es: "es",
  fr: "fr",
  it: "it",
  ja: "ja",
  nl: "nl",
  "pt-BR": "pt-br",
  "zh-Hans": "zh-cn",
};

async function screenshots(language) {
  const locale = locales[language];
  if (!locale) throw new Error("Unknown screenshot language: " + language);
  const { name } = names(language);
  const alias = name("automation.hallway_motion.name");
  const homeName = name("home");
  const hallway = name("area.hallway");
  // The integration never follows a link to a shared file, and on macOS the
  // temporary folder is behind one.
  const root = mkdtempSync(join(realpathSync(tmpdir()), "spook-shots-"));
  const extensions = join(root, "extensions");
  const folder = join(root, "config");
  let browser, home, session;
  try {
    mkdirSync(folder);
    writeFileSync(
      join(folder, "configuration.yaml"),
      "homeassistant:\n  name: Test Home\n",
    );
    const installed = install(
      join(directory, "bin/code-server"),
      join(root, "install"),
      extensions,
      "dist/spook.vsix",
    );
    const bundle = join(extensions, "frenck.spook-" + installed);
    const json = (file) => JSON.parse(readFileSync(join(bundle, file), "utf8"));
    const suffix = locale === "en" ? "" : "." + locale;
    const titles = json("package.nls" + suffix + ".json");
    const command = titles["command.spook.openAutomation"];
    const messages = json("l10n/bundle.l10n" + suffix + ".json");
    browser = await chromium.launch();
    const prepare = (config) => {
      // The test home brings automations and scripts of its own. The website
      // shows only the hallway.
      writeFileSync(join(config, "automations.yaml"), "");
      writeFileSync(join(config, "scripts.yaml"), "");
      installHallway(config);

      // Everything people read, in the language of the page.
      function rename(file, key, original, label) {
        const path = join(config, file);
        const text = readFileSync(path, "utf8");
        const line = key + ": " + original + "\n";
        if (!text.includes(line)) throw new Error("No " + line + " in " + file);
        writeFileSync(
          path,
          text.replace(line, key + ": " + JSON.stringify(label) + "\n"),
        );
      }
      const lightName = name("light.hallway_light");
      rename("configuration.yaml", "name", "Test Home", homeName);
      rename(
        "configuration.yaml",
        "name",
        "Hallway motion",
        name("input_boolean.hallway_motion"),
      );
      rename(
        "configuration.yaml",
        "name",
        "Sleep mode",
        name("input_boolean.sleep_mode"),
      );
      rename(
        "configuration.yaml",
        "name",
        "Hallway illuminance",
        name("input_number.hallway_lux"),
      );
      rename("configuration.yaml", "- name", "Hallway", lightName);
      rename(
        "configuration.yaml",
        "- name",
        "Movie room",
        name("light.living_room_lamp"),
      );
      rename("automations.yaml", "alias", "Hallway lighting", alias);
      rename(
        "scripts.yaml",
        "alias",
        "Movie night",
        name("automation.movie_night.name"),
      );

      // A package and a macro, for the configuration folder.
      const settings = join(config, "configuration.yaml");
      writeFileSync(
        settings,
        readFileSync(settings, "utf8").replace(
          "homeassistant:\n",
          "homeassistant:\n  packages: !include_dir_named packages\n",
        ) +
          // What the automation does, for the log.
          "logger:\n  default: critical\n  logs:\n    homeassistant.components.automation: info\n",
      );
      mkdirSync(join(config, "packages"));
      writeFileSync(
        join(config, "packages/hallway.yaml"),
        `sensor:
  - platform: history_stats
    name: ${JSON.stringify(name("sensor.hallway_light_today"))}
    entity_id: light.hallway
    state: "on"
    type: time
    start: "{{ today_at() }}"
    end: "{{ now() }}"
`,
      );
      mkdirSync(join(config, "custom_templates"));
      writeFileSync(
        join(config, "custom_templates/hallway.jinja"),
        "{% macro dark(lux) %}{{ lux | float(0) < 20 }}{% endmacro %}\n",
      );
    };
    home = await assistant(
      root,
      prepare,
      undefined,
      (created) => (session = created),
    );
    // A run that fails, for the log: a percent sign too many.
    await withSocket(home.url, home.token, async (command) => {
      const act = (domain, service, target) =>
        command("call_service", { domain, service, target });
      const file = join(root, "home/automations.yaml");
      const log = join(root, "home/home-assistant.log");
      const text = readFileSync(file, "utf8");
      writeFileSync(file, text.replace('80 }}"', '80 }}%"'));
      // Without what Home Assistant says when it starts.
      truncateSync(log);
      await act("automation", "reload");
      await act("input_boolean", "turn_on", {
        entity_id: "input_boolean.hallway_motion",
      });
      for (let i = 0; i < 50; i++) {
        if (readFileSync(log, "utf8").includes(" ERROR ")) break;
        await delay(100);
      }
      writeFileSync(file, text);
      await act("automation", "reload");
    });
    // The hallway is a room on a floor, like in a real home.
    await withSocket(home.url, home.token, async (command) => {
      const { floor_id } = await command("config/floor_registry/create", {
        name: name("floor.ground_floor"),
      });
      for (const { area_id } of await command("config/area_registry/list"))
        await command("config/area_registry/update", { area_id, floor_id });
      const { area_id } = await command("config/area_registry/create", {
        name: hallway,
        floor_id,
      });
      const { label_id } = await command("config/label_registry/create", {
        name: name("label.night_light.name"),
      });
      for (const [entity_id, labels] of [
        ["light.hallway", [label_id]],
        ["input_boolean.hallway_motion", []],
        ["input_number.hallway_lux", []],
      ])
        await command("config/entity_registry/update", {
          entity_id,
          area_id,
          labels,
        });
    });
    // One real run, from a motion event at 12 lx, for the recorded run.
    const motion = await hallwayHome(home);
    try {
      await motion.motion(12, 100);
    } finally {
      motion.close();
    }
    // A dashboard for the hallway, made in Home Assistant, that looks like the
    // other pictures of Home Assistant on the website.
    await withSocket(home.url, home.token, async (command) => {
      await command("call_service", {
        domain: "frontend",
        service: "set_theme",
        service_data: { name: "Spook 👻", name_dark: "Spook 👻" },
      });
      await command("frontend/set_user_data", {
        key: "language",
        value: { language },
      });
      await command("lovelace/dashboards/create", {
        url_path: "dashboard-hallway",
        title: hallway,
        icon: "mdi:door-open",
      });
      await command("lovelace/config/save", {
        url_path: "dashboard-hallway",
        config: {
          views: [
            {
              title: hallway,
              path: "hallway",
              cards: [
                { type: "tile", entity: "light.hallway" },
                { type: "tile", entity: "input_number.hallway_lux" },
                { type: "tile", entity: "input_boolean.sleep_mode" },
                { type: "button", entity: "script.movie_night" },
              ],
            },
          ],
        },
      });
    });
    for (const mode of ["dark", "light"]) {
      const profile = join(root, mode);
      mkdirSync(join(profile, "User"), { recursive: true });
      const theme = json("dist/themes/spook-" + mode + ".json");
      const settings = join(profile, "User/settings.json");
      writeFileSync(
        settings,
        JSON.stringify({
          "workbench.secondarySideBar.defaultVisibility": "hidden",
          "workbench.colorTheme": theme.name,
          "breadcrumbs.enabled": false,
          "editor.hover.above": false,
          "workbench.startupEditor": "none",
          "workbench.reduceMotion": "on",
          "editor.minimap.enabled": false,
          "editor.fontSize": 17,
          "editor.padding.top": 12,
          "editor.wordWrap": "on",
          "extensions.autoUpdate": "off",
          "files.autoSave": "off",
        }),
      );
      // The extension supplies its own translations. Register a minimal core
      // pack as in the Studio locale test and capture only the editor.
      if (locale !== "en") {
        const core = join(profile, "core.json");
        writeFileSync(core, JSON.stringify({ contents: {} }));
        writeFileSync(
          join(profile, "User/argv.json"),
          JSON.stringify({ locale }),
        );
        writeFileSync(
          join(profile, "languagepacks.json"),
          JSON.stringify({
            [locale]: {
              hash: "spook-" + locale,
              label: locale,
              extensions: [
                {
                  extensionIdentifier: { id: "spook-test." + locale },
                  version: "1.0.0",
                },
              ],
              translations: { vscode: core },
            },
          }),
        );
      }
      async function take(page, shoot) {
        page.setDefaultTimeout(30000);
        try {
          await shoot(page);
        } catch (error) {
          // Where it stopped, for whoever runs it next.
          if (process.env.SPOOK_SHOT_DEBUG)
            await page.screenshot({ path: process.env.SPOOK_SHOT_DEBUG });
          throw error;
        }
      }
      async function capturing(shoot, connected) {
        await server({
          directory,
          root,
          profile,
          extensions,
          folder,
          browser,
          home: connected,
          installed,
          async check(page) {
            await page.setViewportSize({ width: 1370, height: 840 });
            await take(page, shoot);
          },
        });
      }
      function camera(page) {
        // The pointer moves out of the way, unless the shot is of a hover.
        async function save(key, clip, { hover = false } = {}) {
          if (!shots.includes(key))
            throw new Error("Add " + key + " to screenshot-names.mjs");
          if (!hover) await page.mouse.move(0, 0);
          const picture = await page.screenshot({
            clip,
            scale: "css",
            animations: "disabled",
          });
          await savePicture(picture, language, mode, "vscode-" + key);
        }
        // The side bar and the editor beside it, 595 pixels high.
        async function besideSidebar(key) {
          const left = await page.locator(".part.sidebar").boundingBox();
          const right = await page
            .locator(".monaco-workbench .part.editor")
            .boundingBox();
          const top = Math.max(left.y, right.y);
          await save(key, {
            x: left.x,
            y: top,
            width: right.x + right.width - left.x,
            height: 595,
          });
        }
        return { save, besideSidebar };
      }
      async function themed(page) {
        await page.waitForFunction(
          (focus) =>
            getComputedStyle(document.querySelector(".monaco-workbench"))
              .getPropertyValue("--vscode-focusBorder")
              .trim()
              .toLowerCase() === focus,
          theme.colors.focusBorder.toLowerCase(),
        );
      }
      await capturing(shoot, home);
      await capturing(shootFolder);
      writeFileSync(
        settings,
        JSON.stringify({
          ...JSON.parse(readFileSync(settings, "utf8")),
          // The page is as light or dark as the theme.
          "window.systemColorTheme": "auto",
          // The shot starts below the address of the page. So does the YAML.
          "editor.padding.top": 50,
          "editor.cursorBlinking": "solid",
          "editor.lightbulb.enabled": "off",
          "editor.occurrencesHighlight": "off",
        }),
      );
      await desktopWindow({
        root,
        profile,
        folder,
        home,
        session,
        locale,
        size: { width: 1370, height: 737 },
        check: (page) => take(page, shootLive),
      });
      console.log(language, theme.name);

      async function shoot(page) {
        const { save, besideSidebar } = camera(page);
        await page
          .locator(".statusbar-item")
          .filter({ hasText: homeName })
          .first()
          .waitFor();
        const picker = page.locator(".quick-input-widget");
        const rows = picker.locator(".monaco-list-row:visible");
        await runCommand(page, "Spook: " + command);
        await rows.filter({ hasText: alias }).first().click();
        const editor = page.locator(".monaco-editor:visible").first();
        await editor
          .locator(".view-line")
          .filter({ hasText: "brightness_pct" })
          .first()
          .waitFor();
        await themed(page);
        // The editor from its top, 595 pixels high, grown to take in a
        // widget (like the suggestions) that reaches past it.
        async function capture(key, area = editor, ...widgets) {
          const clip = await area.boundingBox();
          clip.width = Math.min(clip.width, 1012);
          let bottom = clip.y + 595;
          let right = clip.x + clip.width;
          for (const widget of widgets) {
            const box = await widget.boundingBox();
            if (!box) continue;
            bottom = Math.max(bottom, box.y + box.height + 16);
            right = Math.max(right, box.x + box.width + 16);
          }
          clip.height = bottom - clip.y;
          clip.width = Math.min(right, 1370) - clip.x;
          await save(key, clip);
        }
        // All of an area, like the editors side by side, 595 pixels high.
        async function wide(key, area, height = 595) {
          const clip = await area.boundingBox();
          clip.height = Math.min(height, clip.height);
          await save(key, clip);
        }
        // A webview, once its page has something in it. Webviews nest
        // their page in frames of their own.
        async function webview(text) {
          const deadline = Date.now() + 30000;
          const shows = (frame) =>
            frame
              .locator("body")
              .innerText({ timeout: 500 })
              .then(
                (body) => body.includes(text),
                () => false,
              );
          while (Date.now() < deadline) {
            for (const frame of page.frames())
              if (frame !== page.mainFrame() && (await shows(frame))) {
                await page.waitForTimeout(800);
                return;
              }
            await page.waitForTimeout(300);
          }
          if (process.env.SPOOK_SHOT_DEBUG) {
            for (const frame of page.frames())
              console.log(
                frame.url().slice(0, 80),
                (
                  await frame
                    .locator("body")
                    .innerText({ timeout: 500 })
                    .catch(() => "")
                ).slice(0, 300),
              );
          }
          throw new Error("No webview shows " + text);
        }
        async function run(title) {
          await runCommand(page, "Spook: " + title);
        }
        const token = (text) =>
          editor.locator(".view-line span").getByText(text);
        async function shot(key, target, label, reading) {
          const hover = page
            .locator(".monaco-hover:visible")
            .filter({ hasText: messages[label] })
            .filter({ hasText: reading })
            .first();
          for (let i = 0; i < 6; i++) {
            await page.mouse.move(0, 0);
            await page.keyboard.press("Escape");
            await target.hover();
            if (
              await hover.waitFor({ timeout: 1800 }).then(
                () => true,
                () => false,
              )
            )
              break;
          }
          await hover.waitFor({ timeout: 2000 });
          const clip = await editor.boundingBox();
          clip.height = 595;
          await save(key, clip, { hover: true });
        }
        await shot(
          "hallway",
          token("hallway_lux").first(),
          "Condition passes",
          /12.*lx/,
        );
        await shot(
          "brightness",
          token("is_state").first(),
          "Template result",
          /100/,
        );
        await page.mouse.move(0, 0);
        await page.keyboard.press("Escape");

        // The house sidebar, with the automation listed beside its draft.
        await run(titles["command.spook.showPanel"]);
        const sidebar = page.locator(".part.sidebar");
        const folder = sidebar
          .locator(".monaco-list-row")
          .filter({ hasText: messages["Automations"] })
          .first();
        await folder.waitFor();
        // Restored views can open with Automations collapsed or expanded.
        const item = sidebar
          .locator(".monaco-list-row")
          .filter({ hasText: alias })
          .first();
        for (let i = 0; i < 4; i++) {
          if (
            await item.waitFor({ timeout: 2000 }).then(
              () => true,
              () => false,
            )
          )
            break;
          await folder.click();
        }
        await item.waitFor({ timeout: 2000 });
        await page.waitForTimeout(400);
        await besideSidebar("sidebar");

        // Type part of a name where the light goes, and let Spook find it.
        // Without the side bar, the details of a suggestion fit beside it.
        await editor.click();
        await runCommand(page, "View: Close Primary Side Bar");
        await page.locator(".part.sidebar").waitFor({ state: "hidden" });
        const light = "light.hallway";
        await editor
          .locator(".view-line")
          .filter({ hasText: light })
          .first()
          .click();
        await page.keyboard.press("End");
        for (const _ of light) await page.keyboard.press("Backspace");
        await page.keyboard.type("hall");
        const suggest = page.locator(".suggest-widget.visible");
        const details = page.locator(".suggest-details-container:visible");
        await page.keyboard.press("Control+Space");
        await suggest
          .locator(".monaco-list-row")
          .filter({ hasText: light })
          .first()
          .waitFor();
        if (!(await details.isVisible()))
          await page.keyboard.press("Control+Space");
        await details
          .waitFor({ timeout: 5000 })
          .catch(() => console.log(language, "no suggestion details"));
        await page.waitForTimeout(400);
        await capture("suggest", editor, suggest, details);
        await page.keyboard.press("Escape");
        for (const _ of "hall") await page.keyboard.press("Backspace");
        await page.keyboard.type(light);

        // Last night's run, opened from the draft.
        await editor.click();
        await run(titles["command.spook.runHistory"]);
        await rows.filter({ hasText: messages["Finished"] }).first().click();
        await page
          .locator(".statusbar-item:visible")
          .filter({ hasText: messages["Finished"] })
          .filter({ hasText: /\d+\/\d+/ })
          .first()
          .waitFor();
        await page.waitForTimeout(600);
        await capture("run", page.locator(".monaco-editor:visible").first());
        const editors = page.locator(".monaco-workbench .part.editor");
        // A command of VS Code itself, which stays in English.
        async function core(title) {
          await runCommand(page, title);
        }
        async function closeEditors() {
          await core("Notifications: Clear All Notifications");
          await core("View: Close All Editors");
          // The suggestion shot typed in the draft and put it back.
          const discard = page
            .locator(".monaco-dialog-box .monaco-button")
            .filter({ hasText: "Don't Save" })
            .first();
          if (
            await discard.waitFor({ timeout: 1500 }).then(
              () => true,
              () => false,
            )
          )
            await discard.click();
          await page.locator(".tab").first().waitFor({ state: "hidden" });
        }

        // The welcome page, the first thing after connecting.
        await closeEditors();
        await run(titles["command.spook.showWelcome"]);
        await webview(messages["Open an Automation…"]);
        await wide("welcome", editors, Infinity);

        // The whole window, for the home page: the house sidebar next to
        // the welcome page.
        await run(titles["command.spook.showPanel"]);
        await page
          .locator(".part.sidebar .monaco-list-row")
          .filter({ hasText: messages["Automations"] })
          .first()
          .waitFor();
        await core("Notifications: Clear All Notifications");
        await page.waitForTimeout(800);
        await save("window", {
          x: 0,
          y: 0,
          ...page.viewportSize(),
        });
        await core("View: Close Primary Side Bar");

        // The hallway dashboard, and the cards Spook suggests after
        // `type:`. Home Assistant's own cards, from the editor itself.
        await closeEditors();
        await run(titles["command.spook.openDashboard"]);
        await rows.filter({ hasText: hallway }).first().click();
        const board = page.locator(".monaco-editor:visible").first();
        const button = board
          .locator(".view-line")
          .filter({ hasText: "type: button" })
          .first();
        await button.click();
        await page.keyboard.press("End");
        for (const _ of "button") await page.keyboard.press("Backspace");
        await page.keyboard.press("Control+Space");
        await suggest.locator(".monaco-list-row").first().waitFor();
        if (!(await details.isVisible()))
          await page.keyboard.press("Control+Space");
        await details
          .waitFor({ timeout: 5000 })
          .catch(() => console.log(language, "no card details"));
        await page.waitForTimeout(400);
        await capture("dashboard", board, suggest, details);
        await page.keyboard.press("Escape");
        await page.keyboard.type("button");

        // What Spook offers for Copilot and other assistants, over the
        // hallway automation.
        await closeEditors();
        await run(command);
        await rows.filter({ hasText: alias }).first().click();
        await page
          .locator(".monaco-editor:visible .view-line")
          .filter({ hasText: "brightness_pct" })
          .first()
          .waitFor();
        await page.mouse.move(0, 0);
        await run(titles["command.spook.aiAssistance"]);
        await rows.first().waitFor();
        await page.waitForTimeout(400);
        await wide("assistance", editors);
        await page.keyboard.press("Escape");

        // The log of the home. Its error is of the hallway automation, and
        // pointing at that shows how it is now.
        await closeEditors();
        await run(titles["command.spook.openLog"]);
        await rows.first().click();
        await editor
          .locator(".view-line")
          .filter({ hasText: "brightness_pct" })
          .first()
          .click();
        await page.keyboard.press("End");
        await core("Notifications: Clear All Notifications");
        await shot(
          "log",
          token(/^homeassistant\.components/).nth(3),
          "Runs",
          alias,
        );
      }

      // The real dashboard beside its YAML, in the browser tab that only VS Code
      // on the desktop has. Under that page, VS Code keeps a picture of it, and
      // that is what is in the shot.
      async function shootLive(page) {
        const { save } = camera(page);
        const run = (title) => runCommand(page, "Spook: " + titles[title]);
        const tabFrom = async (title) => {
          const [tab] = await Promise.all([
            page.context().waitForEvent("page"),
            run(title),
          ]);
          return tab;
        };
        await page
          .locator(".statusbar-item")
          .filter({ hasText: homeName })
          .first()
          .waitFor();
        await runCommand(page, "View: Close Primary Side Bar");

        // This signs the browser of VS Code in.
        const start = await tabFrom("command.spook.openHomeTab");
        await start.locator("home-assistant-main").waitFor();
        await runCommand(page, "View: Close All Editors");

        await run("command.spook.openDashboard");
        await page
          .locator(".quick-input-widget .monaco-list-row:visible")
          .filter({ hasText: hallway })
          .first()
          .click();
        const card = page
          .locator(".monaco-editor:visible .view-line")
          .filter({ hasText: "light.hallway" })
          .first();
        await card.waitFor();
        const live = await tabFrom("command.spook.previewDashboard");
        const looksAsAsked = (timeout) =>
          live.waitForFunction(
            ([language, dark]) => {
              const hass = document.querySelector("home-assistant")?.hass;
              return (
                hass?.language === language && hass.themes?.darkMode === dark
              );
            },
            [language, mode === "dark"],
            { timeout },
          );
        // Now and then a page never gets its themes. A reload fixes that.
        await looksAsAsked(6000).catch(async () => {
          console.log(language, "reloaded the live dashboard");
          await live.reload();
          await looksAsAsked(30000);
        });
        await live.locator("hui-tile-card").first().waitFor();
        await themed(page);
        await runCommand(page, "Notifications: Clear All Notifications");
        await card.click();
        await page.keyboard.press("End");
        // VS Code takes a new picture of the page every second.
        await page.waitForTimeout(3000);

        const { x, width } = await page
          .locator(".monaco-workbench .part.editor")
          .boundingBox();
        const { y, height } = await page
          .locator(".browser-container")
          .boundingBox();
        await save("live", { x, y, width, height });
      }

      // The configuration folder of a home. Studio Code Server has the folder
      // itself, so this is a window that connects like any other computer.
      async function shootFolder(page) {
        const { besideSidebar } = camera(page);
        await page.goto(new URL("/?ew=true", page.url()).href);
        await page.locator(".monaco-workbench").waitFor();
        await runCommand(
          page,
          "Spook: " + titles["command.spook.openConfigurationFolder"],
        );
        // The list can also have homes it found on the network. Only ever
        // choose this one.
        await page.locator(".quick-input-widget input").first().fill(home.url);
        const address = page
          .locator(".quick-input-widget .monaco-list-row:visible")
          .filter({ hasText: home.url })
          .first();
        const [login] = await Promise.all([
          page.context().waitForEvent("page"),
          address.click(),
        ]);
        // code-server sends addresses of this computer through a proxy that is
        // off here. Go to the sign-in page itself.
        await login.waitForURL("**/auth/authorize?**");
        const { pathname, search } = new URL(login.url());
        await login.goto(
          home.url + pathname.replace(/^\/proxy\/\d+/, "") + search,
        );
        const password = login.locator("input[type=password]");
        await password.fill(home.password);
        await login.locator("input[type=text]").first().fill(home.username);
        await password.press("Enter");
        await page
          .locator(".monaco-dialog-box .monaco-button")
          .filter({ hasText: messages["Open Here"] })
          .first()
          .click();
        await page.waitForURL(/folder=spook-config/);
        const explorer = page.locator(".part.sidebar .monaco-list-row");
        const packages = explorer.filter({ hasText: "packages" }).first();
        const file = explorer.filter({ hasText: "hallway.yaml" }).first();
        await packages.waitFor();
        for (let i = 0; i < 4; i++) {
          if (await file.isVisible()) break;
          await packages.click();
          await page.waitForTimeout(500);
        }
        await file.click();
        await page
          .locator(".monaco-editor:visible .view-line")
          .filter({ hasText: "history_stats" })
          .first()
          .waitFor();
        await page.waitForTimeout(1200);
        await besideSidebar("configuration");
      }
    }
  } finally {
    await browser?.close();
    await home?.close();
    rmSync(root, { recursive: true, force: true });
  }
}
for (const language of (process.env.LANGUAGES ?? "en").split(","))
  await screenshots(language);
