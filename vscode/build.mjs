import { build } from "esbuild";

import { copyFile } from "node:fs/promises";

for (const [entry, platform] of [
  ["desktop", "node"],
  ["extension", "browser"],
]) {
  await build({
    entryPoints: [`src/${entry}.ts`],
    bundle: true,
    platform,
    format: "cjs",
    external: ["vscode"],
    outfile: `dist/${entry}.cjs`,
  });
}

await copyFile(
  "../custom_components/spook/ectoplasms/spook/editor_contract.json",
  "dist/contract.json",
);
await copyFile("../LICENSE.md", "dist/LICENSE.md");
