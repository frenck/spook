import { readFileSync } from "node:fs";

import { type Fake, fakeModule } from "../fake-vscode.ts";

const imports = /^import \{([^}]*)\} from "(\.[^"]+)";/gm;

// Stands in for all that a module imports, and tells what is asked of it. What
// it returns, and what is taken out of it, is a stand-in with a name as well.
export function recorder() {
  const standIns = new Map<string, unknown>();
  const names = new Map<unknown, string>();
  const given = new Map<string, any[]>();
  let told: string[] = [];

  function named(name: string): any {
    const made = standIns.get(name);
    if (made) return made;

    const standIn = new Proxy(() => {}, {
      apply(_, __, args: unknown[]) {
        given.set(name, args);
        told.push(`${name}(${args.map(written).join(", ")})`);
        return named(name);
      },
      get(_, key) {
        if (key === Symbol.iterator) return () => [].values();
        // It is not a promise.
        if (typeof key === "symbol" || key === "then") return undefined;
        return named(`${name}.${key}`);
      },
    });
    standIns.set(name, standIn);
    names.set(standIn, name);
    return standIn;
  }

  function written(value: unknown) {
    const name = names.get(value);
    if (name) return name;
    if (typeof value === "function") return "function";
    return JSON.stringify(value) ?? "undefined";
  }

  // From here on, these modules get a stand-in for every import but each other.
  function replaceImports(modules: URL[]) {
    const real = modules.map(({ href }) => href);
    const wanted = new Map<string, Fake>();

    for (const module of modules) {
      const code = readFileSync(module, "utf8");
      for (const [, items, path] of code.matchAll(imports)) {
        const { href } = new URL(path, module);
        if (real.includes(href)) continue;

        const fake = wanted.get(href) ?? {};
        wanted.set(href, fake);
        for (const item of items.split(",").map((text) => text.trim()))
          if (item && !item.startsWith("type ")) fake[item] = named(item);
      }
    }

    for (const [href, fake] of wanted)
      fakeModule(
        (path, importer) =>
          !!importer &&
          real.includes(importer) &&
          new URL(path, importer).href === href,
        fake,
      );
  }

  return {
    named,
    replaceImports,
    // What it was last called with.
    given: (name: string) => given.get(name)!,
    // How a value of the test is written in what is told.
    call(name: string, value: unknown) {
      names.set(value, name);
    },
    async during(run: () => unknown) {
      told = [];
      await run();
      return told;
    },
  };
}
