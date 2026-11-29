/**
 * Writes a Brotli and a gzip copy next to every file a build writes.
 *
 * Home Assistant compresses nothing it serves from a static path. aiohttp
 * sends `spook.js.br` or `spook.js.gz` in place of `spook.js` when one sits
 * next to it and the browser takes it, and the file itself otherwise.
 * Browsers only ask for Brotli over HTTPS, so a Home Assistant on plain
 * `http://` gets the gzip one: both are needed.
 *
 * A Vite plugin and not a step after the build, so every build writes them:
 * `build`, `build:release`, one workspace on its own, and each rebuild of a
 * `vite build --watch`. aiohttp prefers a compressed copy whenever there is
 * one, so a stale one next to a fresh file would be served in its place.
 * Vite empties the output directory before a build, the old copies too.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

// Fonts are left alone: `.woff2` is compressed already.
const COMPRESSIBLE = /\.(js|css|svg|json)$/;

async function compressFile(path: string): Promise<void> {
  const source = await readFile(path);

  const [brotli, gzipped] = await Promise.all([
    brotliCompressAsync(source, {
      params: {
        [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
      },
    }),
    gzipAsync(source, { level: constants.Z_BEST_COMPRESSION }),
  ]);

  await Promise.all([
    writeFile(`${path}.br`, brotli),
    writeFile(`${path}.gz`, gzipped),
  ]);
}

export function compress(): Plugin {
  return {
    name: "spook-compress",
    apply: "build",
    async writeBundle(options, bundle) {
      const directory = options.dir;
      if (!directory) {
        throw new Error(
          "Spook compresses a build into a directory, not a file.",
        );
      }

      await Promise.all(
        Object.keys(bundle)
          .filter((fileName) => COMPRESSIBLE.test(fileName))
          .map((fileName) => compressFile(join(directory, fileName))),
      );
    },
  };
}
