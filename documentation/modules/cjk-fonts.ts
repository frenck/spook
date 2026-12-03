import { addTemplate, defineNuxtModule } from "@nuxt/kit";
import type { NuxtTemplate } from "nuxt/schema";

// The web font of each language that needs one of its own, see
// `nuxt.config.ts`.
const PAGE_FONTS = {
  "zh-Hans": "Noto Sans SC",
  ja: "Noto Sans JP",
};

const FONT_FACE = /@font-face\s*\{[^}]*\}/g;
const FONT_FAMILY = /font-family:\s*['"]?([^'";]+)/;

// A rule whose family cannot be read would stay in the stylesheet every page
// loads without anyone noticing, so that stops the build instead.
function familyOf(fontFace: string): string {
  const family = FONT_FAMILY.exec(fontFace)?.[1]?.trim();
  if (!family) {
    throw new Error(
      `cjk-fonts: cannot read the font family of \`${fontFace.slice(0, 80)}\`.`,
    );
  }

  return family;
}

/** The `@font-face` rules in a stylesheet that pass a test on their family. */
function fontFaces(css: string, keep: (family: string) => boolean): string {
  return (css.match(FONT_FACE) ?? [])
    .filter((fontFace) => keep(familyOf(fontFace)))
    .join("\n");
}

/**
 * Give the Chinese and the Japanese font rules a stylesheet of their own.
 *
 * Both fonts are `global` in `nuxt.config.ts`: the share cards only get
 * global fonts. @nuxt/fonts writes the `@font-face` rules of every global
 * font into one stylesheet that every page loads, and Google serves these
 * two in slices of a few hundred characters, with a rule per slice per
 * weight. That was 700 rules and 620 KB, render-blocking on every page,
 * for two languages.
 *
 * So they come out of that stylesheet, and each goes into
 * `#build/cjk-fonts/<language>.css`, which only the pages in that language
 * link to: see `app/app.vue`. The share cards do not read the stylesheet,
 * they get the fonts from @nuxt/fonts directly, so they keep both.
 */
export default defineNuxtModule({
  meta: { name: "cjk-fonts" },
  setup(_options, nuxt) {
    const families = new Set(Object.values(PAGE_FONTS));
    let allFontFaces: NuxtTemplate["getContents"];

    nuxt.hook("app:templates", (app) => {
      const global = app.templates.find(
        (template) => template.filename === "nuxt-fonts-global.css",
      );
      if (!global?.getContents) {
        throw new Error(
          "cjk-fonts: @nuxt/fonts wrote no `nuxt-fonts-global.css`, so the Chinese and Japanese fonts have nowhere to come from.",
        );
      }

      // Templates are generated again in development: keep the original.
      allFontFaces ??= global.getContents;

      const read = allFontFaces;
      global.getContents = async (data) =>
        fontFaces(await read(data), (family) => !families.has(family));
    });

    for (const [language, family] of Object.entries(PAGE_FONTS)) {
      addTemplate({
        filename: `cjk-fonts/${language}.css`,
        // Vite only processes a stylesheet that is on disk.
        write: true,
        getContents: async (data) => {
          const css = fontFaces(
            (await allFontFaces?.(data)) ?? "",
            (name) => name === family,
          );
          if (!css) {
            throw new Error(
              `cjk-fonts: @nuxt/fonts has no \`@font-face\` rules for ${family}.`,
            );
          }

          return css;
        },
      });
    }

    // `app/app.vue` names both stylesheets, so Nuxt would have every page
    // preload both: 240 KB of fonts on an English page, for nothing. A
    // Chinese or Japanese page links its own.
    nuxt.hook("build:manifest", (manifest) => {
      if (nuxt.options.dev) {
        return;
      }

      const stylesheets = new Set(
        Object.values(manifest)
          .filter(
            ({ src }) => src && decodeURIComponent(src).includes("cjk-fonts/"),
          )
          .map(({ file }) => file),
      );
      if (stylesheets.size !== Object.keys(PAGE_FONTS).length) {
        throw new Error(
          "cjk-fonts: the font stylesheets are not in the build.",
        );
      }

      // Vite lists a stylesheet under `assets` or under `css`, depending on
      // how it was imported: out of both.
      for (const chunk of Object.values(manifest)) {
        chunk.assets = chunk.assets?.filter((file) => !stylesheets.has(file));
        chunk.css = chunk.css?.filter((file) => !stylesheets.has(file));
      }
    });
  },
});
