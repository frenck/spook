// The pictures of the README, which is Spook's page in the Marketplace of Home
// Assistant, too. Made from the screenshots of the website. See README.md.
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The same words as in the README of that language.
const banners = {
  en: {
    header: ["Your home is haunted.", "In a good way. Meet Spook, your homie."],
    goodbye: ["Happy haunting!", "Spook is friendly. He is just a bit dead."],
  },
  de: {
    header: [
      "Bei dir spukt es.",
      "Auf die gute Art. Das ist Spook, dein Kumpel.",
    ],
    goodbye: [
      "Frohes Spuken!",
      "Spook ist freundlich. Er ist nur ein bisschen tot.",
    ],
  },
  es: {
    header: [
      "Tu casa está embrujada.",
      "En el buen sentido. Te presento a Spook, tu colega.",
    ],
    goodbye: [
      "¡Feliz embrujo!",
      "Spook es simpático. Solo está un poco muerto.",
    ],
  },
  fr: {
    header: [
      "Votre maison est hantée.",
      "Dans le bon sens. Voici Spook, votre pote.",
    ],
    goodbye: ["Bonne hantise !", "Spook est gentil. Il est juste un peu mort."],
  },
  it: {
    header: [
      "La tua casa è infestata.",
      "In senso buono. Ti presento Spook, il tuo compare.",
    ],
    goodbye: ["Buona infestazione!", "Spook è simpatico. È solo un po' morto."],
  },
  ja: {
    header: ["この家、出ます。", "いい意味で。相棒のSpookです。"],
    goodbye: [
      "楽しいおばけライフを！",
      "Spookはやさしいおばけ。ちょっと死んでいるだけ。",
    ],
  },
  nl: {
    header: [
      "Het spookt bij jou thuis.",
      "Op een goede manier. Maak kennis met Spook, je homie.",
    ],
    goodbye: [
      "Veel spookplezier!",
      "Spook is vriendelijk. Hij is alleen een beetje dood.",
    ],
  },
  "pt-BR": {
    header: [
      "Sua casa é assombrada.",
      "No bom sentido. Conheça o Spook, seu mano.",
    ],
    goodbye: [
      "Boa assombração!",
      "O Spook é simpático. Ele só está um pouco morto.",
    ],
  },
  "zh-Hans": {
    header: ["你家闹鬼了。", "是好的那种。认识一下 Spook，你的好兄弟。"],
    goodbye: ["闹鬼愉快！", "Spook 很友好。他只是有点死了。"],
  },
};

const language = process.env.README_LANGUAGE ?? "en";
if (!banners[language]) throw new Error("No README is in " + language);

const here = import.meta.dirname;
const output = language === "en" ? here : join(here, language);
const repository = join(here, "../..");
const screenshots = join(
  repository,
  "documentation/public/images/screenshots",
  language,
);

// The cards are those of the VS Code extension, and it looks for its ghosts and
// fonts from its own directory.
process.chdir(join(repository, "vscode"));
const { studio } =
  await import("../../vscode/test/activation/marketplace/frame.mjs");
const sharp = createRequire(join(repository, "documentation/package.json"))(
  "sharp",
);

// `keep` is how much of the screenshot stays, from the top.
const windows = {
  repairs: {
    from: "repairs-list-movie-night",
    keep: 1110,
    card: { mood: "looking", wide: 860 },
  },
  happiness: { from: "panel-guide-home", card: { mood: "happy" } },
  xray: {
    from: "panel-xray-connections",
    keep: 1920,
    card: { mood: "puzzled", side: "left" },
  },
  energy: {
    from: "panel-xray-energy-always-on",
    keep: 1870,
    card: { mood: "looking" },
  },
  automations: {
    from: "actions-ghost-search",
    keep: 1160,
    card: { mood: "celebrating", wide: 1040 },
  },
};

const themes = [
  ["synthwave", "dark"],
  ["kings-day", "light"],
  ["halloween", "dark"],
  ["birthday", "light"],
];

const pictures = mkdtempSync(join(tmpdir(), "spook-readme-"));

async function cut(from, name, region, mode = "dark") {
  const file = join(pictures, name + "-cut.png");
  const shot = sharp(join(screenshots, mode, from + ".avif"));
  const { width, height } = await shot.metadata();
  await shot
    .extract({ left: 0, top: 0, width, height, ...region })
    .png()
    .toFile(file);
  return file;
}

// The right side of a dashboard in every theme, next to each other.
async function drawThemes(cards) {
  const strips = [];
  for (const [theme, mode] of themes) {
    const region = { left: 1560, width: 1000 };
    const file = await cut(`theme-${theme}-dashboard`, theme, region, mode);
    const data = (await sharp(file).toBuffer()).toString("base64");
    strips.push(
      `<img style="width: 25%" src="data:image/png;base64,${data}" />`,
    );
  }
  await cards.drawn(
    "themes",
    `<div class="card" style="padding: 56px">
      <div class="window" style="display: flex">${strips.join("")}</div>
    </div>`,
  );
}

// The icons the icon browser opens with, picked by hand to show what the set is
// for.
async function drawIcons(cards) {
  const icons = join(repository, "design/icons");
  const names = readFileSync(join(icons, "popular.txt"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .slice(0, 24);
  const tiles = names.map((name) => {
    const [file] = globSync(`*/${name}.svg`, { cwd: icons });
    const path = readFileSync(join(icons, file), "utf8").match(/ d="[^"]+"/)[0];
    return `<div style="padding: 22px 6px 16px; border-radius: 14px; background: #ffffff12; text-align: center">
      <svg viewBox="0 0 24 24" width="72" height="72" fill="#fff"><path${path} /></svg>
      <div style="margin-top: 8px; font-size: 14px; color: #b9f6f5">${name}</div>
    </div>`;
  });
  await cards.drawn(
    "icons",
    `<div class="card" style="display: grid; grid-template-columns: repeat(8, 1fr); gap: 14px; padding: 56px">${tiles.join("")}</div>`,
  );
}

// The conversation on the front page of the website, in the same words. Like
// there, it says that it is a sketch: this is not what any app looks like.
async function drawConversation(cards) {
  const locale = join(
    repository,
    "documentation",
    language === "en"
      ? "locales/en.json"
      : `translations/output/${language}/locale.json`,
  );
  const { question, answer, sketch } = JSON.parse(readFileSync(locale, "utf8"))
    .home.agents;
  const bubble =
    "max-width: 78%; padding: 22px 32px; border-radius: 28px; font-size: 30px; line-height: 1.4";
  await cards.drawn(
    "conversation",
    `<div class="card" style="display: flex; flex-direction: column; gap: 28px; padding: 64px 120px 40px">
      <div style="${bubble}; align-self: flex-end; border-bottom-right-radius: 6px; background: #24fefd; color: #17191b">${question}</div>
      <div style="${bubble}; align-self: flex-start; border-bottom-left-radius: 6px; background: #ffffff1c">${answer}</div>
      <div style="text-align: center; font-size: 20px; color: #ffffff99">${sketch}</div>
    </div>`,
  );
}

const drawings = {
  themes: drawThemes,
  icons: drawIcons,
  conversation: drawConversation,
};

// Hardly a word in these, so every README shows the English ones.
const shared = ["themes", "icons"];

const all = [
  ...Object.keys(banners[language]),
  ...Object.keys(windows),
  ...Object.keys(drawings),
].filter((name) => language === "en" || !shared.includes(name));
const asked = process.argv.slice(2);
for (const name of asked)
  if (!all.includes(name)) throw new Error("No picture is called " + name);

const cards = await studio(pictures, output, language);
try {
  mkdirSync(output, { recursive: true });
  for (const name of asked.length ? asked : all) {
    if (banners[language][name]) {
      const [title, text] = banners[language][name];
      await cards.banner(name, { title, text });
    } else if (drawings[name]) await drawings[name](cards);
    else {
      const { from, keep, card } = windows[name];
      const file = await cut(from, name, keep ? { height: keep } : {});
      await cards.still(name, file, { ...card, framed: true });
    }
    console.log("Made", name, "in", language);
  }
} finally {
  await cards.close();
  rmSync(pictures, { recursive: true, force: true });
}
