// The moving picture: a card is dragged in the live dashboard and its YAML
// follows, then a name is typed in the YAML and the card follows.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCommand } from "../palette.mjs";
import { dashboardTitle } from "./home.mjs";
import { line, openDashboard, tidy } from "./window.mjs";

// A picture of a page has no mouse pointer in it, so draw one.
async function addPointer(live) {
  await live.evaluate(() => {
    const pointer = document.createElement("div");
    pointer.id = "pointer";
    pointer.style =
      "position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none";
    pointer.innerHTML = `<svg width="22" height="28" viewBox="0 0 22 28">
      <path d="M2 2v20l5-5 4 9 4-2-4-8h7z" fill="#fff" stroke="#111"
        stroke-width="1.6" stroke-linejoin="round" />
    </svg>`;
    document.body.append(pointer);
  });
}

// The system draws the card under the pointer during a drag. That is not in a
// picture of the page either, so give the pointer one, held where it took it.
async function pickUp(live, picture, { width, height }) {
  const source = "data:image/png;base64," + picture.toString("base64");
  await live.evaluate(
    ({ source, width, height }) => {
      const image = new Image();
      image.src = source;
      image.style = `position: absolute; left: ${-width / 2}px; top: ${-height / 3}px;
        width: ${width}px; opacity: 0.75; z-index: -1; border-radius: 12px`;
      document.querySelector("#pointer").append(image);
    },
    { source, width, height },
  );
}

const letGo = (live) =>
  live.evaluate(() => document.querySelector("#pointer img").remove());

// The browser tab is a page of its own, so every frame is a picture of the
// window and one of the tab. Returns the frames, how long each stays, and where
// the tab is in the window.
export async function film(page, folder) {
  await runCommand(page, "View: Close Primary Side Bar");
  const live = await openDashboard(page, dashboardTitle);
  await tidy(page);
  await page.waitForTimeout(2000);

  await live.locator("ha-icon-button#dashboardmenu").click();
  await live
    .locator("ha-dropdown-item")
    .filter({ hasText: "Edit dashboard" })
    .first()
    .click();
  await live.locator("hui-card-edit-mode").first().waitFor();
  await live.waitForTimeout(2000);
  await addPointer(live);

  // Past the title and the badges, to the cards.
  await live.mouse.move(280, 300);
  await live.mouse.wheel(0, 175);
  await live.waitForTimeout(500);

  mkdirSync(folder);
  const frames = [];
  async function frame(seconds) {
    const file = join(folder, String(frames.length).padStart(3, "0"));
    const [window, tab] = await Promise.all([
      page.screenshot(),
      live.screenshot(),
    ]);
    writeFileSync(file + "-window.png", window);
    writeFileSync(file + "-tab.png", tab);
    frames.push({ file, seconds });
  }

  let at = { x: 420, y: 440 };
  async function glide(to, steps) {
    const from = at;
    for (let step = 1; step <= steps; step++) {
      // Slow at both ends, like a hand.
      const part = 0.5 - Math.cos((Math.PI * step) / steps) / 2;
      at = {
        x: from.x + (to.x - from.x) * part,
        y: from.y + (to.y - from.y) * part,
      };
      await live.mouse.move(at.x, at.y);
      await live.evaluate(({ x, y }) => {
        document.querySelector("#pointer").style.transform =
          `translate(${x - 2}px, ${y - 2}px)`;
      }, at);
      await live.waitForTimeout(60);
      await frame(0.06);
    }
  }

  const card = (name) =>
    live.locator("hui-tile-card").filter({ hasText: name }).first();
  async function title(name) {
    const { x, y, width, height } = await card(name).boundingBox();
    return { x: x + width / 2, y: y + height / 3 };
  }

  await line(page, "light.christmas_tree").click();
  await page.waitForTimeout(1500);
  await live.mouse.move(at.x, at.y);
  await live.waitForTimeout(500);
  const lamp = await title("Reading lamp");
  const tree = await title("Christmas tree");
  const size = await card("Reading lamp").boundingBox();
  const picture = await card("Reading lamp").screenshot();

  // Drag the lamp to the place of the tree.
  await glide(at, 1);
  await frame(1);
  await glide(lamp, 10);
  await live.mouse.down();
  await live.waitForTimeout(300);
  await pickUp(live, picture, size);
  await glide({ x: tree.x - 40, y: tree.y }, 18);
  await live.waitForTimeout(400);
  await frame(0.4);
  await live.mouse.up();
  await letGo(live);
  await live.waitForTimeout(250);
  await frame(0.2);
  await page.waitForTimeout(1500);
  await frame(1.2);
  await glide({ x: at.x + 60, y: at.y + 210 }, 6);

  // Give it another name in the YAML.
  await line(page, "name: Reading lamp").click();
  await page.keyboard.press("End");
  await frame(0.6);
  for (const _ of "lamp") {
    await page.keyboard.press("Backspace");
    await frame(0.08);
  }
  for (const letter of "corner") {
    await page.keyboard.type(letter);
    await page.keyboard.press("Escape");
    await frame(0.12);
  }
  await page.waitForTimeout(1500);
  await frame(2.2);

  const tab = await page.locator(".browser-container").boundingBox();
  return { frames, tab };
}
