/**
 * Every line of Connections reads on what it lies on: the canvas, a tile,
 * and the halo that lifts the backbone off a tile. The canvas as painted
 * too: a dot of its grid, under the glow where it is strongest. In light
 * and in dark, at 3 to 1, the bar for what is not text. jsdom draws no
 * CSS, so the colours and the opacity are read from the sheets as written,
 * and blended here the way the browser blends them. Only the stepped-back
 * lines, at 0.16 while another network is chosen, are meant to fade.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(join(import.meta.dirname, path), "utf8").replace(
    /\/\*[\s\S]*?\*\//gu,
    "",
  );

const tokens = read("../../../design/tokens.css");
const sheet = read("../src/assets/xray.css");
/** What draws the lines, on the whole home, a floor and a room. */
const component = read("../src/components/xray/XrayConnectionLines.vue");
/** The legend under the lines, on the whole home, a floor and a room. */
const key = readFileSync(
  join(import.meta.dirname, "../src/components/xray/XrayConnectionsKey.vue"),
  "utf8",
);

/** Text that matches itself in a pattern, whatever characters it holds. */
const literally = (text: string) =>
  text.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");

/** The body of a rule, by the rule's selector. */
const ruleBody = (css: string, selector: string) => {
  const body = new RegExp(
    `(?:^|\\})\\s*${literally(selector)}\\s*\\{([^}]*)\\}`,
    "u",
  ).exec(css)?.[1];
  if (body === undefined) throw new Error(`No rule for ${selector}`);

  return body;
};

/** The custom properties a rule sets, by the rule's selector. */
const propertiesOf = (css: string, selector: string) => {
  const body = ruleBody(css, selector);

  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/gu)].map(([, name, value]) => [
      name!,
      value!.trim(),
    ]),
  );
};

/** One declaration of a rule, or undefined when the rule does not set it. */
const declarationOf = (css: string, selector: string, property: string) => {
  const body = ruleBody(css, selector);

  return new RegExp(`(?:^|;)\\s*${literally(property)}:\\s*([^;]+);`, "u")
    .exec(body)?.[1]
    ?.trim();
};

/** The design system's scales, wherever the tokens set them. */
const scales = Object.fromEntries(
  [...tokens.matchAll(/(--color-[\w-]+):\s*(#[\da-f]+);/giu)].map(
    ([, name, value]) => [name!, value!],
  ),
);
const light = propertiesOf(sheet, ".xray");
const dark = { ...light, ...propertiesOf(sheet, ".dark .xray") };

/** A colour as written, through every var() it leans on, as red, green, blue. */
const colourOf = (theme: Record<string, string>, value: string): number[] => {
  const name = /^var\((--[\w-]+)\)$/u.exec(value)?.[1];
  if (name) {
    const next = theme[name] ?? scales[name];
    if (next === undefined) throw new Error(`No value for ${name}`);
    return colourOf(theme, next);
  }

  const hex = /^#([\da-f]{3}|[\da-f]{6})$/iu.exec(value)?.[1];
  if (!hex) throw new Error(`Not a colour I can read: ${value}`);
  const full =
    hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;

  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16));
};

const over = (top: number[], under: number[], opacity: number) =>
  top.map(
    (channel, index) => channel * opacity + under[index]! * (1 - opacity),
  );

const luminance = (colour: number[]) => {
  const [red, green, blue] = colour.map((channel) => {
    const share = channel / 255;
    return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
};

const contrast = (one: number[], other: number[]) => {
  const [lighter, darker] = [luminance(one), luminance(other)].sort(
    (first, second) => second - first,
  );
  return (lighter! + 0.05) / (darker! + 0.05);
};

/** What a line can be drawn in: its network, a hub, weak, and did not get there. */
const strokes = [
  ...Object.keys(light).filter((name) => /^--xray-[\w-]+-line$/u.test(name)),
  "--xray-other",
  "--xray-warn",
  "--xray-bad",
];

/** A colour in CIE Lab, the space a difference of colour is measured in. */
const labOf = (colour: number[]) => {
  const [red, green, blue] = colour.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  // Against the white of D65.
  const [x, y, z] = [
    (0.4124 * red + 0.3576 * green + 0.1805 * blue) / 0.95047,
    0.2126 * red + 0.7152 * green + 0.0722 * blue,
    (0.0193 * red + 0.1192 * green + 0.9505 * blue) / 1.08883,
  ].map((share) =>
    share > 216 / 24389
      ? Math.cbrt(share)
      : (share * 24389) / 27 / 116 + 16 / 116,
  ) as [number, number, number];

  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};

/** How far apart two colours look: CIE76, where 2.3 is just noticeable. */
const differenceOf = (one: number[], other: number[]) => {
  const [first, second] = [labOf(one), labOf(other)];
  return Math.hypot(...first.map((part, index) => part - second[index]!));
};

/** A colour as rgb() writes it, with its alpha: red, green, blue, and alpha. */
const rgbaOf = (value: string): [number[], number] => {
  const match = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/u.exec(value);
  if (!match) throw new Error(`Not a colour I can read: ${value}`);
  const [, red, green, blue, alpha] = match;

  return [[red, green, blue].map(Number), Number(alpha)];
};

/**
 * The glow over the canvas, from the canvas's own rule: a colour mixed with
 * transparent is that colour at its share, strongest where it starts.
 */
const glowOf = () => {
  const background = declarationOf(sheet, ".xray-canvas", "background");
  const match =
    /color-mix\(in oklab, var\((--[\w-]+)\) (\d+)%, transparent\)/u.exec(
      background ?? "",
    );
  if (!match) throw new Error("No glow on the canvas");

  return { colour: `var(${match[1]!})`, opacity: Number(match[2]) / 100 };
};

const opacityOf = (selector: string) =>
  Number(declarationOf(sheet, selector, "opacity") ?? 1);

describe("the lines of Connections", () => {
  it("draws every line at full strength", () => {
    expect(opacityOf(".xray-backbone")).toBe(1);
    expect(sheet).not.toMatch(/\.xray-backbone(?!-halo)[^{]*\{[^}]*opacity/u);
  });

  it("fades a line only when it steps back", () => {
    const opacities = [...component.matchAll(/:opacity="([^"]+)"/gu)]
      .map(([, binding]) => binding!)
      .filter((binding) => !binding.includes("0.3"));

    expect(opacities.length).toBeGreaterThan(0);
    for (const binding of opacities) expect(binding).toMatch(/\? 0\.16 :/u);
  });

  it.each([
    ["light", light],
    ["dark", dark],
  ])("reads every line on all it lies on, in %s", (_name, theme) => {
    const canvas = colourOf(theme, theme["--xray-canvas"]!);
    const tile = colourOf(theme, theme["--xray-tile"]!);
    const halo = colourOf(theme, theme["--xray-panel"]!);
    const haloOpacity = opacityOf(".xray-backbone-halo");
    const lineOpacity = opacityOf(".xray-backbone");

    // The canvas as painted: the dots over its colour, the glow over both.
    const [dot, dotOpacity] = rgbaOf(theme["--xray-dot"]!);
    const glow = glowOf();
    const glowColour = colourOf(theme, glow.colour);
    const glowing = over(glowColour, canvas, glow.opacity);
    const dotGlowing = over(
      glowColour,
      over(dot, canvas, dotOpacity),
      glow.opacity,
    );

    const grounds = {
      canvas,
      tile,
      "the glow": glowing,
      "a dot in the glow": dotGlowing,
      "halo on the canvas": over(halo, canvas, haloOpacity),
      "halo on a tile": over(halo, tile, haloOpacity),
      "halo on a dot in the glow": over(halo, dotGlowing, haloOpacity),
    };

    const tooFaint = strokes.flatMap((name) =>
      Object.entries(grounds).flatMap(([ground, colour]) => {
        const drawn = over(colourOf(theme, theme[name]!), colour, lineOpacity);
        const ratio = contrast(drawn, colour);
        return ratio < 3 ? [`${name} on ${ground}: ${ratio.toFixed(2)}`] : [];
      }),
    );

    expect(tooFaint).toEqual([]);
  });

  it.each([
    ["light", light],
    ["dark", dark],
  ])(
    "tells every network's line from every other, and from Other, a network I only know the hub of, in %s",
    (_name, theme) => {
      const lines = [
        ...Object.keys(theme).filter((name) =>
          /^--xray-[\w-]+-line$/u.test(name),
        ),
        "--xray-other",
      ];

      expect(lines.length).toBeGreaterThan(1);
      const tooAlike = lines.flatMap((name, index) =>
        lines.slice(index + 1).flatMap((otherName) => {
          const difference = differenceOf(
            colourOf(theme, theme[name]!),
            colourOf(theme, theme[otherName]!),
          );
          return difference < 20
            ? [`${name} and ${otherName}: ${difference.toFixed(1)}`]
            : [];
        }),
      );
      expect(tooAlike).toEqual([]);
    },
  );
});

describe("the legend of Connections", () => {
  it("draws Through a hub in a network's colour, and Other in grey beside it", () => {
    // The samples of how a line looks sit in a network drawn here.
    expect(key).toMatch(/:data-way="way"\s+data-xray-legend-lines/u);
    expect(key).not.toMatch(/data-xray-legend-lines[^>]*--xray-muted/u);
    // Other sits in the grey of a hub I only know the hub of.
    expect(key).toMatch(/data-way="hub"\s+data-xray-legend-other/u);
    expect(sheet).toMatch(
      /\[data-way="hub"\][^{]*\{[^}]*--xray-way-line:\s*var\(--xray-other\)/u,
    );
  });
});
