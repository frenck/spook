import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { styles } from "../../src/pages/styles.ts";
import { everyPage, host, logPage, repairPage, useMedia } from "./pages.ts";

useMedia();
const pages = await everyPage();

// Pages without the shared style.
const others = [
  // A browser shows it, and that has no theme of VS Code.
  "desktop/oauth-page.ts",
];

// The two places with a look of their own: the large title of Welcome, and the
// cards of X-ray, which are buttons as a whole.
const special = new Set([
  "connection/welcome-html.ts h1",
  "editor/explore/xray/graph/layout.ts .node",
  "editor/explore/xray/graph/layout.ts .node:enabled:hover",
]);

const look =
  /(?:^|;)\s*(?:font|color|background|border|padding|text-decoration|letter-spacing|box-shadow|opacity|line-height)[a-z-]*\s*:/;

function rulesOf(css: string) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, names, body]) =>
    names
      .replace(/\/\*[^*]*\*\//g, "")
      .split(/,(?![^(]*\))/)
      .map((name) => ({ name: name.trim(), body })),
  );
}

function buttonClasses(html: string) {
  const known = ["primary", "small", "link", "within", "pick", "tab"];
  const used = [...html.matchAll(/<button[^>]* class="([^"]*)"/g)];
  return new Set([...known, ...used.flatMap(([, names]) => names.split(" "))]);
}

test("a page has the shared style, and no buttons or titles of its own", () => {
  for (const [file, html] of pages) {
    const css = /<style nonce="[^"]+">([^]*?)<\/style>/.exec(html)![1];
    assert.ok(css.startsWith(styles), file);

    const classes = buttonClasses(html);
    for (const { name, body } of rulesOf(css.slice(styles.length))) {
      const last = name.split(/[\s>+~]+/).at(-1)!;
      if (/:(?:before|after)$/.test(last) || !look.test(body)) continue;
      const own =
        /^(?:button|h[1-3])(?![\w-])/.test(last) ||
        [...last.matchAll(/\.([\w-]+)/g)].some(([, one]) => classes.has(one));
      if (own) assert.ok(special.has(file + " " + name), file + ": " + name);
    }
  }
});

test("every page that is drawn somewhere is in here", () => {
  const source = new URL("../../src/", import.meta.url);
  const drawn = readdirSync(source, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) =>
      /<!doctype html/i.test(readFileSync(new URL(file, source), "utf8")),
    );
  const known = new Set([...others, ...pages.map(([file]) => file)]);
  assert.deepEqual(drawn.sort(), [...known].sort());
});

test("a page has one main button at most", () => {
  const count = (html: string) =>
    html.split(/<button[^>]* class="primary"/).length - 1;
  for (const [file, html] of pages)
    // Welcome has one for each of its two views, and shows one view.
    assert.ok(count(html) <= (file.includes("welcome") ? 2 : 1), file);

  const main = (html: string) =>
    /data-action="(\w+)" class="primary"/.exec(html)?.[1];
  assert.equal(main(repairPage({ submit: "Next" }, true)), "submit");
  assert.equal(main(repairPage({}, true)), "repair");
  assert.equal(main(repairPage(undefined, true)), "document");
  assert.equal(main(repairPage({ fallback: true })), "home");
  assert.equal(main(repairPage({ finished: true }, true)), undefined);
  assert.equal(main(repairPage()), undefined);
  assert.equal(main(logPage("sure")), "yaml");
  assert.equal(main(logPage("probably")), "yaml");
});

test("a page lets in its own style, its own script and its own ghosts", () => {
  for (const [file, html] of pages) {
    const policy = /Content-Security-Policy" content="([^"]+)"/.exec(html)![1];
    const rules = policy
      .split(";")
      .map((rule) => rule.trim())
      .filter(Boolean);
    const names = rules.map((rule) => rule.split(" ")[0]);
    assert.equal(new Set(names).size, names.length, "the first one counts");
    assert.ok(rules.includes("default-src 'none'"), file);
    assert.ok(rules.includes("base-uri 'none'"), file);
    assert.ok(rules.includes("form-action 'none'"), file);

    for (const rule of rules.slice(1)) {
      const [name, ...sources] = rule.split(" ");
      if (name === "style-src" || name === "script-src")
        assert.match(sources.join(" "), /^'nonce-[\w-]+'$/, file);
      if (name !== "img-src") continue;
      const files = [...html.matchAll(/<img[^>]* src="([^"]+)"/g)].map(
        ([, url]) => url.replace(host, "https://*.vscode-cdn.net"),
      );
      assert.deepEqual(
        sources.filter((source) => source !== "data:"),
        files,
        file,
      );
      assert.equal(sources.includes("data:"), file.includes("icon-page"));
    }
  }
});
