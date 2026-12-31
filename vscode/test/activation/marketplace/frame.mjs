// The cards of the Marketplace page: a window in front of a ghost, the header
// and the goodbye. Needs `npm ci` in documentation/ and frontend/, for the
// image library and the font of the website, and ffmpeg for what moves.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";

import { chromium } from "playwright";

const { resolve: fromFrontend } = createRequire(
  resolve("../frontend/package.json"),
);
const sharp = createRequire(resolve("../documentation/package.json"))("sharp");

const margin = 56;
const above = 108;
const width = 1200;
const cardWidth = width + 2 * margin;

const base64 = (file) => readFileSync(file).toString("base64");
const css = `
  @font-face {
    font-family: "Space Grotesk";
    font-weight: 300 700;
    src: url(data:font/woff2;base64,${base64(
      fromFrontend(
        "@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2",
      ),
    )});
  }
  * { box-sizing: border-box; margin: 0; }
  body { background: transparent; color: #fff; font-family: "Space Grotesk", sans-serif; }
  .card {
    position: relative;
    overflow: hidden;
    width: ${cardWidth}px;
    border-radius: 20px;
    background: radial-gradient(90% 120% at 15% 0%,
      #12646c 0%, #0f3a44 38%, #15202a 72%, #17191b 100%);
  }
  .shot { padding: ${above}px ${margin}px ${margin}px; }
  .peeking { position: absolute; top: 12px; width: 150px; }
  .window {
    position: relative;
    overflow: hidden;
    border-radius: 12px;
    box-shadow: 0 0 0 1px #ffffff22, 0 24px 60px #000a;
  }
  .window img { display: block; width: 100%; }
  .lights { position: absolute; left: 13px; top: 11px; display: flex; gap: 8px; }
  .lights i { width: 12px; height: 12px; border-radius: 50%; }
  .banner { display: flex; align-items: center; gap: 60px; padding: 0 80px; }
  .ghost { flex: none; }
  .ghost svg { display: block; width: 100%; }
  .star { position: absolute; }
  h1 { font-size: 60px; font-weight: 700; letter-spacing: -1.5px; line-height: 1.05; }
  p { margin-top: 18px; color: #b9f6f5; font-size: 27px; }
`;

// VS Code leaves room for the buttons of a Mac, and the system draws them.
const lights = `<div class="lights">
  <i style="background: #ff5f57"></i>
  <i style="background: #febc2e"></i>
  <i style="background: #28c840"></i>
</div>`;

const ghost = (mood) =>
  readFileSync("media/" + mood + "-dark.svg", "utf8")
    // A circle cannot blink, an ellipse can.
    .replace(
      /<circle ([^>]*) r="14"([^>]*)><\/circle>/g,
      '<ellipse class="eye" $1 rx="14" ry="14"$2></ellipse>',
    );

const star = ([x, y, size]) => `<svg class="star" viewBox="-10 -10 20 20"
  style="left: ${x}px; top: ${y}px" width="${size}" height="${size}">
  <path d="M0-10Q1-1 10 0 1 1 0 10-1 1-10 0-1-1 0-10Z" fill="#24fefd" />
</svg>`;

// Both loop: the end of `part`, from 0 to 1, is where it started.
function floats(part) {
  const turn = part * Math.PI * 2;
  const shut = part > 0.44 && part < 0.52;
  document.querySelector(".ghost").style.transform =
    `translateY(${Math.sin(turn) * 10}px) rotate(${Math.sin(turn + 1) * 3}deg)`;
  for (const eye of document.querySelectorAll(".eye"))
    eye.setAttribute("ry", shut ? 2 : 14);
}

function jumps(part) {
  const turn = part * Math.PI * 4;
  document.querySelector(".ghost").style.transform =
    `translateY(${8 - Math.abs(Math.sin(turn)) * 22}px) rotate(${Math.sin(turn) * 5}deg)`;
}

function twinkles(part) {
  for (const [index, star] of document.querySelectorAll(".star").entries()) {
    const light = 0.5 + 0.5 * Math.sin((part + index * 0.23) * Math.PI * 2);
    star.style.opacity = 0.15 + light * 0.85;
    star.style.scale = 0.5 + light * 0.6;
  }
}

const banners = {
  header: {
    mood: "happy",
    size: 210,
    height: 330,
    title: "Home Assistant,<br />right inside VS Code",
    text: "No SSH. No Samba. Just sign in.",
    moves: floats,
    stars: [
      [272, 46, 26],
      [302, 240, 18],
      [62, 76, 16],
      [1230, 50, 24],
      [1170, 260, 16],
    ],
  },
  goodbye: {
    mood: "celebrating",
    size: 170,
    height: 250,
    title: "Happy automating!",
    text: "Spook is friendly. He is just a bit dead.",
    moves: jumps,
    stars: [
      [272, 46, 26],
      [50, 190, 18],
      [62, 76, 16],
      [1230, 50, 24],
      [1170, 180, 16],
    ],
  },
};

const ffmpeg = (...options) =>
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...options]);
// A PNG that moves: every color, and soft corners. A GIF has neither.
const forever = ["-plays", "0", "-f", "apng"];

// The language picks the right letters where the font has none, like Japanese.
export async function studio(temporary, output, language = "en") {
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 2 });
  await page.setViewportSize({ width: cardWidth, height: 1200 });

  async function card(html, path) {
    await page.setContent(
      `<html lang="${language}"><style>${css}</style>${html}</html>`,
    );
    await page.evaluate(() => document.fonts.ready);
    await page.locator(".card").screenshot({ path, omitBackground: true });
  }

  // A window with a ghost behind it. `side` is where he looks over it, and
  // `wide` is for a window smaller than the card.
  const windowCard = (file, { mood, side = "right", framed, wide = width }) =>
    `<div class="card shot">
      <div class="ghost peeking" style="${side}: ${(cardWidth - wide) / 2 + 40}px">${ghost(mood)}</div>
      <div class="window" style="width: ${wide}px; margin: 0 auto">
        <img src="data:image/${/jpe?g$/.test(file) ? "jpeg" : "png"};base64,${base64(file)}" />
        ${framed ? "" : lights}
      </div>
    </div>`;

  async function still(name, file, options) {
    await drawn(name, windowCard(file, options));
  }

  async function drawn(name, html) {
    const path = join(temporary, name + "-card.png");
    await card(html, path);
    // Fewer colors: a third of the size, and no difference to see.
    await sharp(path)
      .resize({ width: 1800 })
      .png({ palette: true, effort: 10, dither: 0.6 })
      .toFile(join(output, name + ".png"));
  }

  async function banner(name, words = {}) {
    const { mood, size, height, title, text, moves, stars } = {
      ...banners[name],
      ...words,
    };
    const folder = join(temporary, name);
    mkdirSync(folder);
    await page.setContent(`<html lang="${language}"><style>${css}</style>
      <div class="card banner" style="height: ${height}px">
        <div class="ghost" style="width: ${size}px">${ghost(mood)}</div>
        <div><h1>${title}</h1><p>${text}</p></div>
        ${stars.map(star).join("")}
      </div></html>`);
    await page.evaluate(() => document.fonts.ready);

    const count = 24;
    for (let index = 0; index < count; index++) {
      await page.evaluate(moves, index / count);
      await page.evaluate(twinkles, index / count);
      await page.locator(".card").screenshot({
        path: join(folder, String(index).padStart(2, "0") + ".png"),
        omitBackground: true,
      });
    }
    ffmpeg(
      ...["-framerate", "10", "-i", join(folder, "%02d.png")],
      ...["-vf", `scale=${cardWidth}:-1:flags=lanczos`, ...forever],
      join(output, name + ".png"),
    );
  }

  // Only the window moves, so the card and the buttons are drawn once.
  async function moving(name, { frames, tab }, options) {
    const list = [];
    for (const { file, seconds } of frames) {
      const joined = file + ".png";
      const scale = 2;
      const live = await sharp(file + "-tab.png")
        .resize(tab.width * scale, tab.height * scale, { fit: "fill" })
        .toBuffer();
      await sharp(file + "-window.png")
        .composite([{ input: live, left: tab.x * scale, top: tab.y * scale }])
        .toFile(joined);
      list.push(`file '${basename(joined)}'`, "duration " + seconds);
    }
    // The last picture only counts for its time when it is named again.
    list.push(list.at(-2));
    const script = join(frames[0].file, "../frames.txt");
    writeFileSync(script, list.join("\n"));

    const back = join(temporary, "back.png");
    await card(windowCard(frames[0].file + ".png", options), back);
    const buttons = join(temporary, "buttons.png");
    await page.setContent(
      `<style>${css} body { position: relative; width: 80px; height: 36px; }</style>${lights}`,
    );
    await page
      .locator("body")
      .screenshot({ path: buttons, omitBackground: true });

    const place = `overlay=${margin}:${above}:shortest=1`;
    ffmpeg(
      ...["-loop", "1", "-i", back],
      ...["-f", "concat", "-i", script],
      ...["-loop", "1", "-i", buttons],
      "-filter_complex",
      [
        `[0]scale=${cardWidth}:-1:flags=lanczos[card]`,
        `[1]scale=${width}:-1:flags=lanczos,fps=15[window]`,
        "[2]scale=80:-1:flags=lanczos[buttons]",
        `[card][window]${place}[shot]`,
        `[shot][buttons]${place}`,
      ].join(";"),
      ...["-r", "15", ...forever, join(output, name + ".png")],
    );
  }

  return { still, drawn, banner, moving, close: () => browser.close() };
}
