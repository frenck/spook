import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { build } from "esbuild";

import {
  integrationCatalog,
  lazyDependencies,
} from "../../lazy-dependencies.mjs";
import manifest from "../../package.json" with { type: "json" };

test("desktop dependencies stay idle until first use and preserve their APIs", async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: join(import.meta.dirname, "../.."),
      contents: `
        import { parseDocument, visit } from "yaml";
        import { WebSocket } from "ws";
        import mdns from "multicast-dns";
        import catalog from "./src/editor/configuration/authoring/integrations.json";
        export const version = catalog.version;
        export const domains = () => catalog.domains;
        export const read = text => {
          const doc = parseDocument(text);
          visit(doc, { Scalar: () => visit.BREAK });
          return doc.get("alias");
        };
        export const socket = () => WebSocket.OPEN;
        export const discover = () => mdns();
      `,
    },
    platform: "node",
    format: "cjs",
    bundle: true,
    minify: true,
    write: false,
    plugins: [
      lazyDependencies,
      integrationCatalog,
      {
        name: "track-initialization",
        setup(build) {
          build.onResolve({ filter: /^(yaml|ws|multicast-dns)$/ }, (args) => ({
            path: args.path,
            external: true,
          }));
        },
      },
    ],
  });
  const loaded = [];
  const module = {};
  const load = createRequire(import.meta.url);
  runInNewContext(outputFiles[0].text, {
    module,
    require(name) {
      loaded.push(name);
      return name === "multicast-dns" ? () => "discovery" : load(name);
    },
  });
  const api = module.exports;
  assert.ok(api.version);
  assert.deepEqual(loaded, []);
  assert.ok(Object.values(api.domains()).some((domain) => domain.name));
  assert.equal(api.domains(), api.domains());
  assert.equal(api.read("alias: Hallway"), "Hallway");
  assert.equal(api.socket(), 1);
  assert.equal(api.discover(), "discovery");
  assert.deepEqual([...new Set(loaded)], ["yaml", "ws", "multicast-dns"]);
});

test("rebuilt desktop and web bundles load without eager formatters", async (t) => {
  // Run the production build without replacing a developer's dist directory.
  const source = join(import.meta.dirname, "../..");
  const root = await mkdtemp(join(tmpdir(), "spook-build-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "vscode");
  await mkdir(cwd);
  for (const path of [
    "src",
    "node_modules",
    "../custom_components",
    "../plugins",
  ])
    await symlink(join(source, path), join(cwd, path), "junction");
  for (const path of ["package.json", "../LICENSE.md"])
    await copyFile(join(source, path), join(cwd, path));

  const retired = ["dist/themes/old.json", "dist/file-icons/old.svg"];
  for (const path of retired) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), "obsolete");
  }
  execFileSync(process.execPath, [join(source, "build.mjs")], { cwd });
  for (const path of retired)
    await assert.rejects(readFile(join(cwd, path)), { code: "ENOENT" });

  const load = createRequire(import.meta.url);
  for (const host of ["main", "browser"]) {
    const code = await readFile(join(cwd, manifest[host]), "utf8");
    // Allow room for growth while catching an unminified production build.
    assert.ok(Buffer.byteLength(code) < 3_000_000, manifest[host]);
    const module = {};
    const vscode = new Proxy(
      { env: { language: "nl" }, l10n: { t: (message) => message } },
      { get: (target, key) => target[key] ?? class {} },
    );
    runInNewContext(code, {
      module,
      console,
      URL,
      TextEncoder,
      TextDecoder,
      ...(host === "main" ? { process } : {}),
      Intl: {
        __proto__: Intl,
        get DateTimeFormat() {
          return assert.fail("Eager date formatting");
        },
        get ListFormat() {
          return assert.fail("Eager list formatting");
        },
      },
      require(name) {
        if (name === "vscode") return vscode;
        assert.ok(host === "main" && isBuiltin(name), name);
        return load(name);
      },
    });
    assert.equal(typeof module.exports.activate, "function");
  }
});
