import { appendFile, copyFile, cp, readFile, rm } from "node:fs/promises";

import { build } from "esbuild";

import { integrationCatalog, lazyDependencies } from "./lazy-dependencies.mjs";
import { buildThemes } from "./themes/build.mjs";

for (const [entry, platform] of [
  ["desktop", "node"],
  ["extension", "browser"],
]) {
  await build({
    entryPoints: [`src/${entry}.ts`],
    bundle: true,
    define: {
      // Avoid optional native modules in the universal desktop package.
      "process.env.WS_NO_BUFFER_UTIL": "true",
      "process.env.WS_NO_UTF_8_VALIDATE": "true",
      __SPOOK_MARKETPLACE__: String(
        entry === "desktop" && process.argv.includes("--marketplace"),
      ),
    },
    platform,
    format: "cjs",
    external: ["vscode"],
    minify: true,
    plugins: [
      ...(platform === "node" ? [lazyDependencies] : []),
      integrationCatalog,
      {
        name: "spook-template-messages",
        setup(build) {
          build.onLoad(
            { filter: /spook[\\/]translations[\\/]en\.json$/ },
            async ({ path }) => {
              const { check } = JSON.parse(await readFile(path, "utf8"))
                .config_panel.code_editor;
              return {
                loader: "json",
                contents: JSON.stringify({
                  config_panel: { code_editor: { check } },
                }),
              };
            },
          );
        },
      },
    ],
    // VS Code Web 1.100 appends .js to other suffixes, including .cjs.
    outfile: platform === "browser" ? "dist/extension.js" : "dist/desktop.cjs",
  });
}

await copyFile(
  "../custom_components/spook/ectoplasms/spook/editor/contract.json",
  "dist/contract.json",
);
await copyFile("../custom_components/spook/brand/icon.png", "dist/spook.png");
await copyFile("../LICENSE.md", "dist/LICENSE.md");

for (const dependency of [
  "yaml",
  "multicast-dns",
  "ws",
  "dns-packet",
  "thunky",
  "@leichtgewicht/ip-codec",
]) {
  const license = await readFile(`node_modules/${dependency}/LICENSE`, "utf8");
  await appendFile("dist/LICENSE.md", `\n## ${dependency}\n\n${license}\n`);
}

// Replace the previous copy so retired workflows cannot ship in a later build.
const skill = "skills/home-assistant";
await rm(`dist/${skill}`, { recursive: true, force: true });
await cp(`../plugins/spook/${skill}`, `dist/${skill}`, { recursive: true });

// Both directories ship by glob. Drop retired themes and icons on rebuild.
for (const directory of ["dist/themes", "dist/file-icons"]) {
  await rm(directory, { recursive: true, force: true });
}
await buildThemes();
