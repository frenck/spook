// The pictures of the Marketplace page: VS Code on the desktop with the packaged
// extension, connected to a home of its own. See showcase/README.md.
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { desktopWindow } from "../desktop-window.mjs";
import { assistant } from "../web/home/assistant.mjs";
import { film } from "./film.mjs";
import { studio } from "./frame.mjs";
import { dashboardTitle, furnish, homeName, prepare, wakeUp } from "./home.mjs";
import {
  connected,
  line,
  openAutomation,
  openDashboard,
  sidebar,
  tidy,
} from "./window.mjs";

const output = resolve("showcase");

const windows = {
  dashboard: {
    size: { width: 1440, height: 860 },
    card: { mood: "happy" },
    async shoot(page) {
      await sidebar(page);
      await openDashboard(page, dashboardTitle);
      await line(page, "light.christmas_tree").click();
      await page.keyboard.press("End");
      await tidy(page);
      // VS Code takes a new picture of the tab every second.
      await page.waitForTimeout(4000);
    },
  },
  hallway: {
    size: { width: 1180, height: 640 },
    card: { mood: "looking" },
    async shoot(page) {
      await sidebar(page);
      await openAutomation(page, "Hallway light on motion");
      await tidy(page);
      await pointAt(page, "hallway_light_level", "Condition passes");
    },
  },
  debug: {
    size: { width: 1180, height: 700 },
    card: { mood: "puzzled" },
    async shoot(page, home) {
      await openAutomation(page, "Wake-up light");
      const step = line(page, "action: light.turn_on");
      await step.click();
      await page.keyboard.press("F5");
      await page.locator(".debug-toolbar").waitFor();
      await step.click();
      await page.keyboard.press("F9");
      await page.waitForTimeout(1500);

      await wakeUp(home);
      await page.locator(".debug-top-stack-frame-line").first().waitFor();
      // Two rounds further, so there is something to see.
      for (let round = 0; round < 2; round++) {
        await page.waitForTimeout(1000);
        await page.keyboard.press("F5");
        await page.waitForTimeout(3500);
      }
      await tidy(page);
    },
  },
};

// Rest the pointer on a word until its hover says what it should.
async function pointAt(page, word, text) {
  const target = page
    .locator(".monaco-editor:visible .view-line span")
    .getByText(word)
    .first();
  const hover = page
    .locator(".monaco-hover:visible")
    .filter({ hasText: text })
    .first();
  for (let attempt = 0; attempt < 6; attempt++) {
    await page.mouse.move(0, 0);
    await target.hover();
    const shown = await hover.waitFor({ timeout: 2500 }).then(
      () => true,
      () => false,
    );
    if (shown) break;
  }
  await hover.waitFor({ timeout: 1000 });
  await page.waitForTimeout(500);
}

const settings = {
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  "workbench.colorTheme": "Spook Dark",
  "workbench.startupEditor": "none",
  "workbench.reduceMotion": "on",
  "window.systemColorTheme": "auto",
  "debug.internalConsoleOptions": "neverOpen",
  "debug.openDebug": "openOnSessionStart",
  "editor.hover.above": false,
  "editor.minimap.enabled": false,
  "editor.fontSize": 14,
  "editor.cursorBlinking": "solid",
  "editor.lightbulb.enabled": "off",
  "editor.occurrencesHighlight": "off",
  "extensions.autoUpdate": "off",
  "files.autoSave": "off",
  "spook.debug.enabled": true,
};

const all = ["header", "dashboard", "live", "hallway", "debug", "goodbye"];
const asked = process.argv.slice(2);
for (const name of asked)
  if (!all.includes(name)) throw new Error("No picture is called " + name);
const names = asked.length ? asked : all;

// The integration never follows a link to a shared file, and on macOS the
// temporary folder is behind one.
const root = mkdtempSync(join(realpathSync(tmpdir()), "spook-page-"));
const pictures = join(root, "pictures");
let home, session, cards;

// Every picture gets a window of its own, without the tabs of the one before.
async function inWindow(name, size, check) {
  // Short: VS Code puts a socket in it, and macOS only allows 104 characters.
  const profile = join(root, name);
  mkdirSync(join(profile, "User"), { recursive: true });
  writeFileSync(join(profile, "User/settings.json"), JSON.stringify(settings));
  await desktopWindow({
    root,
    profile,
    // The configuration folder of the home, like after signing in.
    folder: `spook-config://${encodeURIComponent(homeName)}/config`,
    home,
    session,
    locale: "en",
    size,
    answer: "Attach Debugger",
    async check(page) {
      page.setDefaultTimeout(30000);
      try {
        await connected(page);
        await check(page);
      } catch (error) {
        // Where it stopped, for whoever runs it next.
        if (process.env.SPOOK_SHOT_DEBUG)
          await page.screenshot({ path: process.env.SPOOK_SHOT_DEBUG });
        throw error;
      }
    },
  });
}

try {
  mkdirSync(pictures);
  cards = await studio(pictures, output);

  if (names.some((name) => name === "live" || windows[name])) {
    home = await assistant(
      root,
      prepare,
      undefined,
      (created) => (session = created),
    );
    await furnish(home);
  }

  for (const name of names) {
    if (name === "live") {
      let shot;
      await inWindow(name, { width: 1200, height: 760 }, async (page) => {
        shot = await film(page, join(pictures, "film"));
      });
      await cards.moving(name, shot, { mood: "looking", side: "left" });
    } else if (windows[name]) {
      const { size, card, shoot } = windows[name];
      const file = join(pictures, name + ".png");
      await inWindow(name, size, async (page) => {
        await shoot(page, home);
        await page.screenshot({ path: file, animations: "disabled" });
      });
      await cards.still(name, file, card);
    } else {
      await cards.banner(name);
    }
    console.log("Made", name);
  }

  // A picture somebody took of their own home. It has a frame already.
  const own = process.env.SPOOK_OWN_PICTURE;
  if (own) {
    await cards.still("jarvis", own, { mood: "celebrating", framed: true });
    console.log("Made jarvis");
  }
} finally {
  await cards?.close();
  await home?.close();
  rmSync(root, { recursive: true, force: true });
}
