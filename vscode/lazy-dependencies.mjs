import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Keep the single-file desktop package. A normal static import runs all of
// these CommonJS packages before VS Code even calls activate. Export getters
// let esbuild bundle the same require() calls behind first use instead.
export const lazyDependencies = {
  name: "spook-desktop-dependencies",
  setup(build) {
    build.onResolve({ filter: /^(yaml|ws|multicast-dns)$/ }, (args) => {
      if (args.kind === "import-statement")
        return { path: args.path, namespace: "deferred" };
    });
    build.onLoad({ filter: /.*/, namespace: "deferred" }, ({ path }) => {
      const load = `require(${JSON.stringify(path)})`;
      const contents =
        path === "multicast-dns"
          ? `module.exports = (...args) => ${load}(...args);`
          : Object.keys(require(path))
              .map((key) => {
                const name = JSON.stringify(key);
                return `Object.defineProperty(exports, ${name}, {
                  enumerable: true, get() { return ${load}[${name}]; }
                });`;
              })
              .join("\n");
      return { contents, resolveDir: import.meta.dirname };
    });
  },
};

// Keep the catalog version available for migration checks without creating
// hundreds of schemas before the first configuration document is opened.
export const integrationCatalog = {
  name: "spook-integration-catalog",
  setup(build) {
    build.onLoad(
      { filter: /authoring[\\/]integrations\.json$/ },
      async ({ path }) => {
        const { version, domains } = JSON.parse(await readFile(path, "utf8"));
        return {
          contents: `let data;
            export default {
              version: ${JSON.stringify(version)},
              get domains() { return data ??= ${JSON.stringify(domains)}; }
            };`,
        };
      },
    );
  },
};
