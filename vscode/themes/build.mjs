import { mkdir, readFile, writeFile } from "node:fs/promises";

import { palette } from "./catalog.mjs";
import { buildFileIcons } from "./file-icons.mjs";
import { colorTheme } from "./theme.mjs";

export async function buildThemes() {
  await buildFileIcons("dist/file-icons");
  const manifest = JSON.parse(await readFile("package.json", "utf8"));
  await mkdir("dist/themes", { recursive: true });
  for (const { path, label, uiTheme } of manifest.contributes.themes) {
    const [, id, mode] =
      /^\.\/dist\/themes\/([a-z_]+)-(dark|light)\.json$/.exec(path);
    const theme = colorTheme(
      label,
      mode,
      await palette(id, mode),
      uiTheme.startsWith("hc-"),
    );
    await writeFile(path, JSON.stringify(theme) + "\n");
  }
}
