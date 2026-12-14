import { addTemplate, addTypeTemplate, defineNuxtModule } from "@nuxt/kit";
import { sizesOnDisk } from "../screenshots/files";
import { LANGUAGES } from "../shared/utils/languages";

/**
 * How big every screenshot is, as `#build/screenshot-sizes.mjs`, by language
 * and name. A browser that knows the size of a picture keeps its place free.
 * Without it, the page jumps when the picture arrives.
 *
 * Read from the files, as most screenshots are cropped to what they show: a
 * longer word in another language makes a bigger picture.
 *
 * For `useScreenshotSizes` only, and only on the server: these are thousands
 * of sizes, and a page needs the few of its own screenshots.
 */
export default defineNuxtModule({
  meta: { name: "screenshot-sizes" },
  setup() {
    addTemplate({
      filename: "screenshot-sizes.mjs",
      getContents: async () => {
        const sizes = Object.fromEntries(
          await Promise.all(
            LANGUAGES.map(async ({ code }) => [code, await sizesOnDisk(code)]),
          ),
        );
        return `export default ${JSON.stringify(sizes)};`;
      },
    });

    addTypeTemplate({
      filename: "types/screenshot-sizes.d.ts",
      getContents: () =>
        [
          `declare module "#build/screenshot-sizes.mjs" {`,
          `  type Size = { width: number; height: number };`,
          `  const sizes: Record<string, Record<string, { light: Size; dark: Size }>>;`,
          `  export default sizes;`,
          `}`,
        ].join("\n"),
    });
  },
});
