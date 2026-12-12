/** How a picture is saved, for the website and for its share cards. */
import { mkdirSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { formatOf, MODES, SCREENSHOTS, webpOnDisk } from "./files.ts";
import { shareShots, usedShots } from "./used.ts";

const onShareCards = shareShots();

/** Write a picture where the website finds it. */
export async function savePicture(
  picture: Buffer,
  language: string,
  theme: string,
  name: string,
): Promise<void> {
  const folder = join(SCREENSHOTS, language, theme);
  mkdirSync(folder, { recursive: true });

  // AVIF, as there are thousands of them: half the size of lossless WebP,
  // and no difference to see. With the colors at full resolution (4:4:4), or
  // colored text and thin lines get a blur. It keeps the transparency of a
  // cut-out.
  await sharp(picture)
    .avif({ quality: 65, chromaSubsampling: "4:4:4" })
    .toFile(join(folder, `${name}.avif`));
  // The one from before the tool made AVIF.
  rmSync(join(folder, `${name}.webp`), { force: true });

  // What draws the share cards cannot read AVIF. It shows them 560 wide, so
  // this is twice that.
  if (theme === "dark" && onShareCards.has(name)) {
    const copies = join(SCREENSHOTS, language, "share");
    mkdirSync(copies, { recursive: true });
    await sharp(picture)
      .resize({ width: 1120, withoutEnlargement: true })
      .webp({ quality: 85, effort: 6, smartSubsample: true })
      .toFile(join(copies, `${name}.webp`));
  }
}

/**
 * Bring the screenshots the tool does not make along, once a language is
 * AVIF: the website then no longer looks at WebP, and they would be holes.
 */
export async function convertHandMade(
  language: string,
  made: Set<string>,
): Promise<void> {
  if (formatOf(language) !== "avif") {
    return;
  }

  const used = usedShots();
  for (const mode of MODES) {
    for (const name of webpOnDisk(language, mode)) {
      if (made.has(name) || !used.has(name)) {
        continue;
      }
      const file = join(SCREENSHOTS, language, mode, `${name}.webp`);
      await savePicture(await readFile(file), language, mode, name);
    }
  }
}
