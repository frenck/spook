/**
 * Fails when the dashboard bundle gets too big to load on every page.
 *
 * Every user downloads it on every page, whether a dashboard of theirs uses
 * Spook or not. That is `spook.js` and every chunk it imports statically,
 * and the chunks those import. What an element loads later with `import()`
 * does not count here: it only loads when that element is on screen.
 *
 * Counted the way it goes over the wire: the `.gz` and `.br` the build
 * writes next to each file, which Home Assistant sends in its place. The
 * budget is in gzip, what a Home Assistant on plain `http://` sends.
 * Brotli, for HTTPS, is printed next to it.
 *
 * Run it after `npm run build`.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { parseAst } from "vite";

// 51 since the camera wall: main was 10 bytes under 50, and a strategy
// costs a few hundred bytes in the bundle even with all of it behind an
// `import()`, for its name and description in the new dashboard dialog.
const BUDGET_IN_KB = 51;

const directory = fileURLToPath(
  new URL("../../custom_components/spook/static/dashboard", import.meta.url),
);
const entry = join(directory, "spook.js");

/**
 * What a module imports statically: `import ... from`, `export ... from` and
 * a bare `import "..."`. Those sit at the top level of a module, always. An
 * `import()` is an expression and loads later. Only relative paths, the
 * build's own chunks. Parsed, not searched: the same words in a string are
 * not an import.
 */
function staticImports(path: string, source: Buffer): string[] {
  const { body } = parseAst(source.toString("utf8"));

  return body.flatMap((node) => {
    if (
      (node.type === "ImportDeclaration" ||
        node.type === "ExportAllDeclaration" ||
        node.type === "ExportNamedDeclaration") &&
      typeof node.source?.value === "string" &&
      /^\.\.?\//.test(node.source.value)
    ) {
      return [join(dirname(path), node.source.value)];
    }
    return [];
  });
}

interface Weighed {
  path: string;
  raw: number;
  gzip: number;
  brotli: number;
}

function read(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch {
    console.error(
      `No ${relative(directory, path)} at ${path}. Run npm run build first.`,
    );
    process.exit(1);
  }
}

/** Weighs a file by the compressed copies next to it, checked to be its own. */
function weigh(path: string, source: Buffer): Weighed {
  const gzip = read(`${path}.gz`);
  const brotli = read(`${path}.br`);

  // aiohttp sends a compressed copy whenever there is one, also a stale one.
  if (
    !gunzipSync(gzip).equals(source) ||
    !brotliDecompressSync(brotli).equals(source)
  ) {
    console.error(
      `The compressed copies of ${relative(directory, path)} are not of this build. Run npm run build.`,
    );
    process.exit(1);
  }

  return { path, raw: source.length, gzip: gzip.length, brotli: brotli.length };
}

/** Everything that loads with the entry, the entry first. */
function eager(path: string, seen = new Set<string>()): Weighed[] {
  if (seen.has(path)) {
    return [];
  }
  seen.add(path);

  const source = read(path);
  const imports = staticImports(path, source);

  return [
    weigh(path, source),
    ...imports.flatMap((imported) => eager(imported, seen)),
  ];
}

const kb = (bytes: number) => (bytes / 1024).toFixed(2);

const files = eager(entry);
for (const file of files) {
  console.log(
    `  ${relative(directory, file.path)}: ${kb(file.gzip)} KB gzip, ${kb(file.brotli)} KB Brotli, ${kb(file.raw)} KB raw`,
  );
}

const gzipInKb = files.reduce((total, file) => total + file.gzip, 0) / 1024;
const brotliInKb = files.reduce((total, file) => total + file.brotli, 0) / 1024;
const summary = `The dashboard bundle loads ${files.length} ${files.length === 1 ? "file" : "files"} on every page: ${gzipInKb.toFixed(2)} KB gzipped (${brotliInKb.toFixed(2)} KB with Brotli), the budget is ${BUDGET_IN_KB} KB gzipped`;

if (gzipInKb > BUDGET_IN_KB) {
  console.error(
    `${summary}. Move what is heavy behind an import() in the element that needs it: see "A dashboard element" in frontend/README.md.`,
  );
  process.exit(1);
}

console.log(`${summary}.`);
