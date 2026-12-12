import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

import { SHARE_SCREENSHOTS } from "../app/utils/shareScreenshots.ts";
import {
  formatOf,
  shareCopiesOnDisk,
  shotsOnDisk,
} from "../screenshots/files.ts";
import { shareShots } from "../screenshots/used.ts";
import { DEFAULT_LANGUAGE, LANGUAGES } from "../shared/utils/languages.ts";

const CONTENT = new URL("../content/", import.meta.url);

// A missing picture gives no error anywhere: the share card is made while
// the site is built, and it is only a hole in the card.
test("every share screenshot is there, in the dark", () => {
  for (const { code } of LANGUAGES) {
    // The website looks at the light ones to tell what a language has.
    const light = new Set(shotsOnDisk(code, "light"));
    const dark = new Set(shotsOnDisk(code, "dark"));
    // Before its first run to AVIF a language has no copies, and the cards
    // show the screenshots themselves.
    const copies =
      formatOf(code) === "avif" ? new Set(shareCopiesOnDisk(code)) : dark;

    for (const name of shareShots()) {
      // Not made in this language: the card shows the English one.
      if (code !== DEFAULT_LANGUAGE && !light.has(name)) {
        continue;
      }
      assert.ok(copies.has(name), `${code}: no share card copy of "${name}"`);
    }
  }
});

// A page that moves takes its card along only when the map moves with it.
test("every page with a share screenshot is a page", () => {
  const paths = new Set(
    readdirSync(CONTENT, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".md"))
      .map((name) => {
        const text = readFileSync(new URL(name, CONTENT), "utf8");
        const frontMatter = text.match(/^---\n([\s\S]*?\n)---\n/)?.[1];
        return frontMatter && parse(frontMatter)?.path;
      }),
  );

  for (const path of Object.keys(SHARE_SCREENSHOTS)) {
    assert.ok(paths.has(path), `${path} is not the path of any page`);
  }
});
