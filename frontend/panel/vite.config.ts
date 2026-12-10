import { fileURLToPath } from "node:url";
import ui from "@nuxt/ui/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";
import router from "vue-router/vite";
import {
  agentToolIcons,
  agentToolIconsPlugin,
} from "../scripts/agent-tool-icons.ts";
import { compress } from "../scripts/compress.ts";
import { spookIcon } from "../scripts/spook-icons.ts";
import { AREA_ICONS } from "./src/area-icons.ts";

const root = fileURLToPath(new URL(".", import.meta.url));

// The repository, for the design system's tokens and the ghost in
// `design/`, which the website uses too.
const repository = fileURLToPath(new URL("../..", import.meta.url));

// Into the integration, which serves it. Not in git: a release builds it.
const outDir = fileURLToPath(
  new URL("../../custom_components/spook/static/panel", import.meta.url),
);

export default defineConfig({
  // Its own directory, also when the tests run from the workspace root, so
  // `src/pages` is always this package's.
  root,
  // Relative, so the fonts and chunks are asked for next to the file that
  // names them. Spook serves the panel from a path of its own, not from the
  // root of the site, where an absolute `/assets/...` would look.
  base: "./",
  plugins: [
    // A page is a file in `src/pages/`. Before vue(), which it hands the
    // pages to.
    router({ root, dts: false }),
    vue(),
    // `virtual:spook-icon/<name>`: one icon of Spook's own set.
    spookIcon(),
    // `virtual:spook-agent-tool-icons`: the icons the tools for AI agents
    // name in Python, which the scan below cannot see.
    agentToolIconsPlugin(),
    ui({
      // The icons the panel uses go into the bundle. A Home Assistant can be
      // offline, so none of them are fetched from the Iconify API. The scan
      // finds the names in the code, `.ts` files too: out of the box it
      // reads templates only, and an icon named in code was left out, then
      // asked of the Iconify API, and drawn as nothing offline. The icons of
      // areas X-ray draws come from the user, so they are listed. So are the
      // icons of the tools for AI agents, which come from Python: a name the
      // set does not have fails the build.
      icon: {
        clientBundle: {
          scan: { globInclude: ["src/**/*.{vue,ts}"] },
          icons: [
            ...AREA_ICONS.map((name) => `mdi:${name}`),
            ...agentToolIcons().mdi.map((name) => `mdi:${name}`),
          ],
        },
      },
      // Dark or light is Home Assistant's call, not the browser's. The panel
      // follows `hass.themes.darkMode`, see src/theme.ts.
      colorMode: false,
      ui: {
        // The website's palette, from design/tokens.css.
        colors: {
          primary: "spook",
          neutral: "ink",
          error: "tongue",
          success: "emerald",
          warning: "orange",
          info: "blue",
        },
        // No text under 12 pixels. A small badge is 10 out of the box.
        badge: {
          variants: {
            size: {
              sm: { base: "text-xs/3" },
            },
          },
        },
      },
    }),
    compress(),
  ],
  server: {
    fs: { allow: [repository] },
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: "es2020",
    // One stylesheet, which the element in the entry links.
    cssCodeSplit: false,
    rolldownOptions: {
      // A script, not a page: Home Assistant loads a panel in an iframe by
      // its module. `index.html` is only for `npm run dev`.
      input: "src/main.ts",
      output: {
        // One file, no chunks. Home Assistant asks for the entry with the
        // version in its query string. A chunk imports from the entry by its
        // plain name, without one, and that loads a second copy of the
        // panel, with a Vue of its own. The panel only loads when somebody
        // opens it, so one file costs nothing elsewhere.
        inlineDynamicImports: true,
        // The names Home Assistant and the entry ask for, so they never
        // change. The fonts get a hash in theirs.
        entryFileNames: "spook-panel.js",
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css"))
            ? "spook-panel.css"
            : "assets/[name]-[hash][extname]",
      },
    },
  },
});
