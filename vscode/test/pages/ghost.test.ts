import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { drawGhost, ghostFolder } from "../../src/pages/ghost.ts";
import { styles } from "../../src/pages/styles.ts";
import {
  devicePage,
  everyPage,
  graphPage,
  repairPage,
  useMedia,
  webview,
} from "./pages.ts";

const media = new URL("../../media/", import.meta.url);
const originals = new URL("../../../design/spook/export/", import.meta.url);

test("without its media folder a page is whole, and loads nothing", () => {
  const { html, policy } = drawGhost(webview, ["happy"], "happy");
  assert.equal(html, '<div class="ghost" id="ghost" aria-hidden="true"></div>');
  assert.equal(policy, "");
  assert.deepEqual(ghostFolder(), []);
});

test("the ghosts are the originals, and move once", () => {
  const files = readdirSync(media).filter((name) => /\.(gif|svg)$/.test(name));
  const ghosts = files.flatMap((name) => {
    const [, mood, theme, type] =
      /^(\w+)-(dark|light)\.(gif|svg)$/.exec(name) ?? [];
    return mood ? [{ name, mood, theme, type }] : [];
  });
  assert.equal(new Set(ghosts.map(({ mood }) => mood)).size, 5);
  for (const { name, mood, theme, type } of ghosts) {
    const original = readFileSync(
      new URL(`${type}/${theme}/spook_${mood}.${type}`, originals),
    ).toString("latin1");
    // Only this extension makes a GIF start over.
    const loop = type === "gif" ? original.indexOf("!\xff\x0bNETSCAPE2.0") : 0;
    const once =
      type === "gif"
        ? original.slice(0, loop) + original.slice(loop + 19)
        : original;
    assert.ok(loop >= 0, name);
    assert.ok(
      readFileSync(new URL(name, media)).toString("latin1") === once,
      name,
    );
  }
});

test("each ghost is there, for both themes, and nobody has to hear him", async () => {
  useMedia();
  const names = new Set(readdirSync(media));
  let seen = 0;
  for (const [file, html] of await everyPage())
    for (const [, url] of html.matchAll(
      /<img[^>]* alt="" [^>]*src="([^"]+)"/g,
    )) {
      assert.ok(names.has(url.split("/").at(-1)!), file + " " + url);
      seen++;
    }
  assert.ok(seen > 0);
  const { html } = drawGhost(webview, ["looking", "puzzled"], "puzzled");
  assert.match(html, /^<div class="ghost" id="ghost" aria-hidden="true">/);
  assert.match(html, /data-mood="looking" hidden>/);
  assert.match(html, /data-mood="puzzled"><div class="dark">/);
});

test("he stands still for who asked for that, here or in the system", () => {
  const still = /\.ghost \.moving \{display:none\}/;
  assert.match(
    styles,
    /\.vscode-reduce-motion \.ghost \.moving \{display:none/,
  );
  assert.match(
    styles,
    /\.vscode-reduce-motion \.ghost \.still \{display:block/,
  );
  const [, system] = styles.split("@media(prefers-reduced-motion:reduce)");
  assert.match(system, still);
});

test("he is only there for good news, or for nothing at all", () => {
  useMedia();
  const mood = (html: string) => /data-mood="(\w+)">/.exec(html)?.[1];
  assert.equal(mood(repairPage({ finished: true, done: true })), "celebrating");
  assert.equal(mood(repairPage({ finished: true })), undefined);
  assert.equal(mood(repairPage({ submit: "Next" })), undefined);
  assert.equal(mood(repairPage()), undefined);

  // Nothing there is not the same as not everything was read.
  assert.equal(mood(graphPage()), "asleep");
  assert.equal(mood(graphPage("partial")), undefined);

  assert.equal(mood(devicePage()), "asleep");
  assert.equal(
    mood(devicePage({ id: "light.hall", name: "Hall" } as never)),
    undefined,
  );
});
